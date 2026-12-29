/**
 * Unified approval centre. Every approvable thing (content, timesheets, leave,
 * expenses, milestones, change requests, budgets, purchases, research,
 * commission agreements, payments) creates an ApprovalRequest with one step
 * per stage of its policy. Modules register effect handlers that run in the
 * same transaction as the final decision, so an approval and its effect can
 * never get out of step.
 */
import { DEFAULT_POLICIES, ApprovalType, StageDef, decide, Decision, APPROVAL_TYPES, canAccessRecord } from '@dulan/domain';
import { prisma, Tx, notFound, forbidden, badRequest } from '../../lib/core.js';
import { audit, notify, usersWithRole } from '../../lib/services.js';
import type { AuthUser } from '../../middleware/auth.js';

export interface ApprovalEffects {
  onApproved?: (tx: Tx, req: { id: number; entityId: number; entityType: string; payloadHash: string | null }, actor: AuthUser) => Promise<void>;
  onRejected?: (tx: Tx, req: { id: number; entityId: number; entityType: string }, actor: AuthUser, decision: Decision, comment: string) => Promise<void>;
  /** Runs after each intermediate stage approval (e.g. move content to client review). */
  onStageApproved?: (tx: Tx, req: { id: number; entityId: number; entityType: string; currentStage: number }, actor: AuthUser) => Promise<void>;
}
const effects = new Map<string, ApprovalEffects>();
export const registerApprovalEffects = (type: ApprovalType, e: ApprovalEffects) => effects.set(type, e);

async function policyStages(tx: Tx, type: ApprovalType): Promise<StageDef[]> {
  const p = await tx.approvalPolicy.findUnique({ where: { type }, include: { stages: { orderBy: { position: 'asc' } } } });
  if (p?.active && p.stages.length) return p.stages.map((s) => ({ position: s.position, name: s.name, roleKey: s.roleKey, userId: s.userId, useManager: s.useManager, useClient: s.useClient, dueHours: s.dueHours }));
  return DEFAULT_POLICIES[type];
}

export interface CreateApprovalInput {
  type: ApprovalType;
  entityType: string;
  entityId: number;
  title: string;
  summary?: string;
  requestedById: number;
  managerUserId?: number | null;
  clientUserIds?: number[];
  payloadHash?: string | null;
  /** Skip stages (e.g. client stage when the client has no portal user). */
  skipClientStage?: boolean;
  /** Free-standing requests (purchase, budget) have no entity to supersede. */
  standalone?: boolean;
}

export async function createApproval(tx: Tx, input: CreateApprovalInput) {
  // Cancel any pending request for the same entity & type (e.g. resubmission after changes).
  if (!input.standalone) await tx.approvalRequest.updateMany({ where: { type: input.type, entityType: input.entityType, entityId: input.entityId, status: 'PENDING' }, data: { status: 'CANCELLED' } });
  let stages = await policyStages(tx, input.type);
  if (input.skipClientStage || !(input.clientUserIds?.length)) stages = stages.filter((s) => !s.useClient);
  if (!stages.length) throw badRequest('No approval stages are configured for this request type.');
  const now = Date.now();
  const req = await tx.approvalRequest.create({
    data: {
      type: input.type, entityType: input.entityType, entityId: input.entityId, title: input.title.slice(0, 255), summary: input.summary, requestedById: input.requestedById,
      totalStages: stages.length, currentStage: 1, payloadHash: input.payloadHash ?? null, dueAt: new Date(now + (stages[0].dueHours ?? 48) * 3600_000),
    },
  });
  let due = now;
  for (let i = 0; i < stages.length; i++) {
    const s = stages[i];
    due += (s.dueHours ?? 48) * 3600_000;
    const assignees: (number | null)[] = s.useClient ? input.clientUserIds ?? [] : s.useManager ? [input.managerUserId ?? null] : s.userId ? [s.userId] : [null];
    for (const assigneeId of assignees) {
      await tx.approvalStep.create({
        data: { requestId: req.id, stage: i + 1, name: s.name, assigneeId, roleKey: s.useManager && !input.managerUserId ? 'operations_manager' : s.roleKey ?? null, isClient: !!s.useClient, dueAt: new Date(due) },
      });
    }
  }
  await notifyStage(tx, req.id, 1);
  await audit(tx, input.requestedById, 'approval.requested', input.entityType, input.entityId, { approvalId: req.id, type: input.type });
  return req;
}

async function notifyStage(tx: Tx, requestId: number, stage: number) {
  const req = await tx.approvalRequest.findUniqueOrThrow({ where: { id: requestId }, include: { steps: { where: { stage } } } });
  const userIds = req.steps.map((s) => s.assigneeId).filter((x): x is number => !!x);
  const roles = req.steps.map((s) => s.roleKey).filter((x): x is string => !!x);
  if (roles.length) userIds.push(...(await usersWithRole([...roles, 'super_admin'], tx)).filter((id) => id !== req.requestedById));
  await notify({ userIds, type: 'approval.pending', title: `Approval needed: ${APPROVAL_TYPES[req.type as ApprovalType] ?? req.type}`, body: req.title, entityType: 'approval', entityId: req.id, link: `/approvals/${req.id}`, dedupeKey: `approval-${req.id}-stage-${stage}` }, tx);
}

interface ReviewableRequest { type: string; entityId: number; status: string; currentStage: number; requestedById: number; steps: { stage: number; decision: string; assigneeId: number | null; roleKey: string | null }[] }

/**
 * Holders of `leave.approve` (HR, operations, department managers) may decide the manager stage of a
 * leave request for employees in their scope, even when it is assigned to somebody else. Stages an
 * administrator gave to a specific role or user stay with that reviewer.
 */
async function isLeaveReviewer(tx: Tx, u: AuthUser, req: ReviewableRequest): Promise<boolean> {
  if (req.type !== 'leave' || u.kind === 'CLIENT') return false;
  const stage = (await policyStages(tx, 'leave')).filter((s) => !s.useClient)[req.currentStage - 1];
  if (!stage?.useManager) return false;
  const lr = await tx.leaveRequest.findUnique({ where: { id: req.entityId }, select: { employee: { select: { userId: true, departmentId: true } } } });
  return !!lr && canAccessRecord(u, 'leave.approve', { ownerIds: [lr.employee.userId], departmentId: lr.employee.departmentId, teamUserIds: u.teamUserIds });
}

/** Whether the user can decide the current stage now (same rules as decideApproval). */
export async function canDecideApproval(tx: Tx, u: AuthUser, req: ReviewableRequest): Promise<boolean> {
  if (req.status !== 'PENDING') return false;
  const current = req.steps.filter((s) => s.stage === req.currentStage && s.decision === 'PENDING');
  if (!current.length) return false;
  if (u.isAdmin && u.kind !== 'CLIENT') return true;
  if (req.requestedById === u.id) return false;
  return current.some((s) => s.assigneeId === u.id || (u.kind !== 'CLIENT' && !s.assigneeId && s.roleKey === u.roleKey)) || isLeaveReviewer(tx, u, req);
}

export async function decideApproval(requestId: number, actor: AuthUser, decision: Decision, comment?: string) {
  return prisma.$transaction(async (tx) => {
    const req = await tx.approvalRequest.findUnique({ where: { id: requestId }, include: { steps: true } });
    if (!req) throw notFound('Approval request not found.');
    // Client users may only act on client steps of their own client's items.
    const current = req.steps.filter((s) => s.stage === req.currentStage);
    if (actor.kind === 'CLIENT' && !current.some((s) => s.isClient && s.assigneeId === actor.id)) throw forbidden();
    const isReviewer = await isLeaveReviewer(tx, actor, req);
    const state = decide(
      { status: req.status as 'PENDING', currentStage: req.currentStage, totalStages: req.totalStages, requestedById: req.requestedById, steps: req.steps.map((s) => ({ stage: s.stage, assigneeId: s.assigneeId, roleKey: s.roleKey, decision: s.decision as 'PENDING' })) },
      { id: actor.id, roleKeys: [actor.roleKey], isAdmin: actor.isAdmin && actor.kind !== 'CLIENT', isReviewer },
      decision, comment,
    );
    // Record the decision on the actor's step (or the first pending step of the stage for role-based steps).
    const step = current.find((s) => s.decision === 'PENDING' && s.assigneeId === actor.id) ?? current.find((s) => s.decision === 'PENDING' && (!s.assigneeId || actor.isAdmin || isReviewer))!;
    await tx.approvalStep.update({ where: { id: step.id }, data: { decision, comment, decidedById: actor.id, decidedAt: new Date() } });
    // Other parallel steps of the same stage are closed with the same outcome.
    await tx.approvalStep.updateMany({ where: { requestId, stage: req.currentStage, decision: 'PENDING', id: { not: step.id } }, data: { decision: decision === 'APPROVED' ? 'APPROVED' : 'CANCELLED', comment: `Closed by ${actor.name}'s decision` } });
    const updated = await tx.approvalRequest.update({
      where: { id: requestId },
      data: { status: state.status, currentStage: state.currentStage, decidedAt: state.status === 'PENDING' ? null : new Date() },
    });
    const fx = effects.get(req.type);
    if (state.status === 'APPROVED') await fx?.onApproved?.(tx, updated, actor);
    else if (state.status === 'PENDING') { await fx?.onStageApproved?.(tx, updated, actor); await notifyStage(tx, requestId, state.currentStage); }
    else await fx?.onRejected?.(tx, updated, actor, decision, comment ?? '');
    await audit(tx, actor.id, `approval.${decision.toLowerCase()}`, req.entityType, req.entityId, { approvalId: requestId, stage: req.currentStage, comment });
    if (state.status !== 'PENDING')
      await notify({ userIds: [req.requestedById], type: 'approval.decided', title: `${APPROVAL_TYPES[req.type as ApprovalType] ?? req.type} ${state.status.toLowerCase().replace('_', ' ')}`, body: `${req.title}${comment ? ` — ${comment}` : ''}`, entityType: 'approval', entityId: req.id, link: `/approvals/${req.id}` }, tx);
    return updated;
  });
}

/** Where-clause for requests the user can act on now. */
export function inboxWhere(u: AuthUser) {
  return {
    status: 'PENDING' as const,
    steps: { some: { decision: 'PENDING' as const, OR: [{ assigneeId: u.id }, ...(u.kind === 'CLIENT' ? [] : [{ assigneeId: null, roleKey: u.roleKey }]), ...(u.isAdmin && u.kind !== 'CLIENT' ? [{ assigneeId: null }] : [])] } },
  };
}
