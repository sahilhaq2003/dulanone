/** Multi-stage approval logic used by the approval centre. */
export type Decision = 'APPROVED' | 'REJECTED' | 'CHANGES_REQUESTED';
export interface StageDef { position: number; name: string; roleKey?: string | null; userId?: number | null; useManager?: boolean; useClient?: boolean; dueHours?: number }
export interface StepState { stage: number; assigneeId: number | null; roleKey: string | null; decision: 'PENDING' | Decision | 'CANCELLED' }
export interface RequestState { status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CHANGES_REQUESTED' | 'CANCELLED'; currentStage: number; totalStages: number; requestedById: number; steps: StepState[] }

export class ApprovalError extends Error {}

export const APPROVAL_TYPES = {
  social_post: 'Social media post',
  deliverable: 'Client deliverable',
  timesheet: 'Timesheet',
  leave: 'Leave request',
  expense: 'Expense / claim',
  payment: 'Payment',
  milestone: 'Project milestone',
  change_request: 'Scope change',
  marketing_budget: 'Marketing budget',
  purchase: 'Purchase request',
  research: 'Research findings',
  commission_agreement: 'Commission agreement',
} as const;
export type ApprovalType = keyof typeof APPROVAL_TYPES;

/** Default single/multi stage policies; editable under Administration → Workflow settings. */
export const DEFAULT_POLICIES: Record<ApprovalType, StageDef[]> = {
  social_post: [{ position: 1, name: 'Marketing manager review', roleKey: 'marketing_manager' }, { position: 2, name: 'Client approval', useClient: true, dueHours: 72 }],
  deliverable: [{ position: 1, name: 'Project manager review', roleKey: 'project_manager' }, { position: 2, name: 'Client acceptance', useClient: true, dueHours: 120 }],
  timesheet: [{ position: 1, name: 'Supervisor review', useManager: true }],
  leave: [{ position: 1, name: 'Manager approval', useManager: true }],
  expense: [{ position: 1, name: 'Manager approval', useManager: true }, { position: 2, name: 'Finance approval', roleKey: 'finance_officer' }],
  payment: [{ position: 1, name: 'Finance review', roleKey: 'finance_officer' }],
  milestone: [{ position: 1, name: 'Project manager sign-off', roleKey: 'project_manager' }, { position: 2, name: 'Client acceptance', useClient: true }],
  change_request: [{ position: 1, name: 'Internal approval', roleKey: 'operations_manager' }, { position: 2, name: 'Client approval', useClient: true }],
  marketing_budget: [{ position: 1, name: 'Director approval', roleKey: 'director' }],
  purchase: [{ position: 1, name: 'Manager approval', useManager: true }, { position: 2, name: 'Director approval', roleKey: 'director' }],
  research: [{ position: 1, name: 'Marketing manager approval', roleKey: 'marketing_manager' }],
  commission_agreement: [{ position: 1, name: 'Director approval', roleKey: 'director' }],
};

/**
 * Applies a decision on the current stage. Rejection/changes stop the request.
 * Approval advances to the next stage or completes the request.
 * Requesters can never approve their own request.
 */
export function decide(state: RequestState, actor: { id: number; roleKeys: string[]; isAdmin?: boolean; /** Holds a permission that makes them a reviewer of this request (e.g. leave.approve). */ isReviewer?: boolean }, decision: Decision, comment?: string): RequestState {
  if (state.status !== 'PENDING') throw new ApprovalError('This request is no longer pending.');
  if (actor.id === state.requestedById && !actor.isAdmin) throw new ApprovalError('You cannot approve your own request.');
  if (decision !== 'APPROVED' && !comment?.trim()) throw new ApprovalError('Give a reason when rejecting or requesting changes.');
  const step = state.steps.find((s) => s.stage === state.currentStage && s.decision === 'PENDING');
  if (!step) throw new ApprovalError('No pending step at the current stage.');
  const allowed = actor.isAdmin || actor.isReviewer || step.assigneeId === actor.id || (step.roleKey != null && actor.roleKeys.includes(step.roleKey));
  if (!allowed) throw new ApprovalError('You are not a reviewer for this stage.');
  const steps = state.steps.map((s) => (s === step ? { ...s, decision } : s));
  if (decision !== 'APPROVED') return { ...state, steps, status: decision };
  if (state.currentStage >= state.totalStages) return { ...state, steps, status: 'APPROVED' };
  return { ...state, steps, currentStage: state.currentStage + 1 };
}

export function isOverdue(dueAt: Date | null, now = new Date()): boolean {
  return !!dueAt && dueAt.getTime() < now.getTime();
}
