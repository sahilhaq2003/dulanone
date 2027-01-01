/**
 * Resource registry shared by backend and frontend.
 *  - Backend: generic, permission-checked, audited CRUD for each resource.
 *  - Frontend: list tables, filters and create/edit forms rendered from the
 *    same definitions, validated with the same Zod schemas.
 * Domain operations with side effects (posting journals, invoicing, timers,
 * workflow transitions, approvals) are NOT generic: those resources are marked
 * `readOnly` / `createVia` and have dedicated endpoints.
 */
import { z } from 'zod';

export type FieldType = 'text' | 'textarea' | 'number' | 'money' | 'percent' | 'date' | 'datetime' | 'select' | 'boolean' | 'email' | 'url' | 'phone' | 'ref' | 'tags' | 'json' | 'color';

export interface FieldDef {
  name: string;
  label: string;
  type: FieldType;
  required?: boolean;
  options?: readonly string[];
  ref?: { resource: string; labelField?: string };
  /** Show as a column in list views. */
  list?: boolean;
  /** Field is filterable in list views. */
  filter?: boolean;
  readOnly?: boolean;
  /** Extra permission needed to read or write this field (e.g. salary). */
  sensitive?: string;
  max?: number;
  help?: string;
  /** Hide on create form. */
  editOnly?: boolean;
  default?: unknown;
}

export interface ScopeRule {
  owner?: string[]; // user-id fields that make the principal an owner
  assigneeRelation?: { relation: string; userField: string }; // e.g. members/userId
  department?: string;
  client?: string; // client-id field for portal users
}

export interface ResourceDef {
  key: string;
  model: string; // Prisma delegate name
  label: string;
  plural: string;
  permissions: { view: string; create?: string; edit?: string; delete?: string };
  fields: FieldDef[];
  search: string[];
  defaultSort?: { field: string; dir: 'asc' | 'desc' };
  scope?: ScopeRule;
  /** archived: `archived` flag · active: `active` flag · status: status → Inactive · statusArchived: status → Archived (recycle bin, restorable) */
  softDelete?: 'archived' | 'active' | 'status' | 'statusArchived';
  readOnly?: boolean;
  /** Where records are created when not via generic create. */
  createVia?: string;
  include?: Record<string, unknown>;
  /** Fields set by server from the session on create. */
  stampUser?: string;
  module: string;
}

const PRIORITY = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const;
const EMPLOYMENT = ['FULL_TIME', 'PART_TIME', 'INTERN', 'CONTRACT', 'FREELANCE'] as const;
const PROJECT_TYPES = ['website', 'software', 'business_system', 'social_media', 'digital_marketing', 'automation', 'internal', 'custom'] as const;
const PROJECT_STATUS = ['Pending', 'Planning', 'In progress', 'On hold', 'Completed', 'Cancelled', 'Closed'] as const;
const TASK_STATUS = ['To do', 'In progress', 'In review', 'Blocked', 'Done'] as const;

const f = (name: string, label: string, type: FieldType, extra: Partial<FieldDef> = {}): FieldDef => ({ name, label, type, ...extra });
const ref = (name: string, label: string, resource: string, extra: Partial<FieldDef> = {}): FieldDef => f(name, label, 'ref', { ref: { resource }, ...extra });

export const RESOURCES: ResourceDef[] = [
  {
    key: 'users', model: 'user', label: 'User', plural: 'Users', module: 'admin', createVia: '/admin/users',
    permissions: { view: 'admin.users', edit: 'admin.users' }, search: ['name', 'email'], defaultSort: { field: 'name', dir: 'asc' }, softDelete: 'active',
    fields: [f('name', 'Name', 'text', { required: true, list: true }), f('email', 'Email', 'email', { required: true, list: true, readOnly: true }), f('kind', 'Kind', 'select', { options: ['STAFF', 'CLIENT', 'CONTRACTOR'], list: true, filter: true, readOnly: true }), ref('roleId', 'Role', 'roles', { required: true, list: true, filter: true }), ref('managerId', 'Manager', 'users'), ref('clientId', 'Client (portal users)', 'clients'), f('active', 'Active', 'boolean', { list: true }), f('mfaEnabled', 'MFA', 'boolean', { list: true, readOnly: true }), f('lastLoginAt', 'Last login', 'datetime', { list: true, readOnly: true })],
  },
  {
    key: 'roles', model: 'role', label: 'Role', plural: 'Roles', module: 'admin', createVia: '/admin/roles',
    permissions: { view: 'admin.roles', edit: 'admin.roles' }, search: ['name', 'key'],
    fields: [f('key', 'Key', 'text', { list: true, readOnly: true }), f('name', 'Name', 'text', { required: true, list: true }), f('description', 'Description', 'textarea'), f('isSystem', 'System role', 'boolean', { list: true, readOnly: true })],
  },
  // ---------------------------------------------------------------- CRM
  {
    key: 'clients', model: 'client', label: 'Client', plural: 'Clients', module: 'crm',
    permissions: { view: 'clients.view', create: 'clients.create', edit: 'clients.edit', delete: 'clients.delete' },
    search: ['name', 'referenceNo', 'email', 'phone'], defaultSort: { field: 'name', dir: 'asc' }, softDelete: 'archived',
    scope: { owner: ['accountManagerId'], client: 'id' },
    fields: [
      f('referenceNo', 'Reference', 'text', { list: true, readOnly: true, editOnly: true }),
      f('name', 'Company name', 'text', { required: true, list: true, max: 190 }),
      ref('industryId', 'Industry', 'industries', { list: true, filter: true }),
      f('email', 'Email', 'email', { list: true }), f('phone', 'Telephone', 'phone', { list: true }),
      f('registrationNo', 'Company registration no.', 'text', { max: 60 }), f('phone2', 'Secondary telephone', 'phone'),
      f('website', 'Website', 'url'), f('address', 'Registered address', 'textarea'), f('billingAddress', 'Billing address', 'textarea', { help: 'Printed under Bill To on invoices. Leave empty to use the registered address.' }),
      f('tin', 'TIN', 'text'), f('vatNumber', 'VAT registration no.', 'text', { max: 40 }),
      f('billingType', 'Billing type', 'select', { options: ['One-time', 'Recurring', 'Retainer', 'Milestone'] }),
      f('billingEmail', 'Billing email', 'email'), f('billingNotes', 'Billing notes', 'textarea'),
      f('budget', 'Budget (LKR)', 'money'), f('requirements', 'Requirements', 'textarea'),
      ref('accountManagerId', 'Account manager', 'users', { list: true, filter: true }),
      f('status', 'Status', 'select', { options: ['Prospect', 'Trial', 'Active', 'Paused', 'Former'], list: true, filter: true, default: 'Active', help: 'Trial = 14-day free trial only; not a paying client until paid activation.' }),
      f('notes', 'Notes', 'textarea'),
    ],
  },
  {
    key: 'client-contacts', model: 'clientContact', label: 'Contact person', plural: 'Contact persons', module: 'crm',
    permissions: { view: 'clients.view', create: 'clients.edit', edit: 'clients.edit', delete: 'clients.edit' },
    search: ['name', 'email', 'phone'], scope: { client: 'clientId' },
    fields: [ref('clientId', 'Client', 'clients', { required: true, list: true, filter: true }), f('name', 'Name', 'text', { required: true, list: true }), f('role', 'Designation', 'text', { list: true }), f('email', 'Email', 'email', { list: true }), f('phone', 'Phone', 'phone', { list: true }), f('phone2', 'Secondary phone', 'phone'), f('isPrimary', 'Primary', 'boolean'), f('isBilling', 'Billing contact (invoices)', 'boolean', { list: true }), f('isApprover', 'Approves content', 'boolean', { list: true })],
  },
  {
    key: 'client-social-profiles', model: 'clientSocialProfile', label: 'Social profile', plural: 'Social profiles', module: 'crm',
    permissions: { view: 'clients.view', create: 'clients.edit', edit: 'clients.edit', delete: 'clients.edit' }, search: ['url', 'handle'],
    fields: [ref('clientId', 'Client', 'clients', { required: true, list: true, filter: true }), f('platform', 'Platform', 'select', { options: ['facebook', 'instagram', 'linkedin', 'tiktok', 'youtube', 'x', 'other'], required: true, list: true }), f('url', 'URL', 'url', { required: true, list: true }), f('handle', 'Handle', 'text', { list: true })],
  },
  {
    key: 'industries', model: 'industry', label: 'Industry', plural: 'Industries', module: 'crm',
    permissions: { view: 'services.view', create: 'services.manage', edit: 'services.manage', delete: 'services.manage' }, search: ['name'],
    fields: [f('name', 'Name', 'text', { required: true, list: true }), f('catalogueKey', 'Catalogue key', 'text', { list: true }), f('subtypes', 'Sub-types', 'textarea'), f('notes', 'Notes', 'textarea')],
  },
  {
    key: 'leads', model: 'lead', label: 'Lead', plural: 'Leads', module: 'sales',
    permissions: { view: 'leads.view', create: 'leads.create', edit: 'leads.edit', delete: 'leads.delete' },
    search: ['name', 'referenceNo', 'contactPerson', 'email', 'phone'], defaultSort: { field: 'createdAt', dir: 'desc' }, softDelete: 'archived',
    scope: { owner: ['ownerId'] }, stampUser: 'ownerId',
    fields: [
      f('referenceNo', 'Reference', 'text', { list: true, readOnly: true, editOnly: true }),
      f('name', 'Business name', 'text', { required: true, list: true }), f('contactPerson', 'Contact person', 'text', { list: true }),
      f('phone', 'Phone', 'phone', { list: true }), f('email', 'Email', 'email'),
      ref('industryId', 'Industry', 'industries', { filter: true }), ref('stageId', 'Stage', 'pipeline-stages', { required: true, list: true, filter: true }),
      f('source', 'Source', 'select', { options: ['Facebook', 'Instagram', 'Website', 'Referral', 'Cold call', 'WhatsApp', 'Event', 'Import', 'Lead research', 'Other'], filter: true, list: true }),
      f('budget', 'Budget (LKR)', 'money', { list: true }), f('winProbability', 'Win probability %', 'percent'),
      ref('packageId', 'Interested package', 'packages'), f('requirements', 'Requirements', 'textarea'),
      f('nextFollowUpAt', 'Next follow-up', 'datetime', { list: true }), ref('ownerId', 'Sales owner', 'users', { list: true, filter: true }),
      f('lostReason', 'Lost reason', 'textarea'), f('holdUntil', 'Hold until', 'date'), f('notes', 'Notes', 'textarea'),
      ref('clientId', 'Converted client', 'clients', { readOnly: true, editOnly: true }),
      ref('campaignId', 'Campaign', 'sales-campaigns', { filter: true }), f('salesTrack', 'Sales track', 'select', { options: ['inbound', 'outbound'], filter: true }),
      f('campaignStatus', 'Campaign status', 'text', { readOnly: true, editOnly: true }), f('metaLeadId', 'Meta lead ID', 'text', { max: 80 }),
      f('jobTitle', 'Job title', 'text'), f('businessType', 'Business type', 'text'), f('marketingGoal', 'Marketing goal', 'textarea'), f('screeningNotes', 'Screening notes', 'textarea'),
    ],
  },
  {
    key: 'sales-campaigns', model: 'salesCampaign', label: 'Campaign', plural: 'Campaigns', module: 'sales',
    permissions: { view: 'campaigns.view', create: 'campaigns.manage', edit: 'campaigns.manage', delete: 'campaigns.manage' },
    search: ['name', 'code'], defaultSort: { field: 'startDate', dir: 'desc' }, softDelete: 'statusArchived',
    fields: [
      f('code', 'Code', 'text', { required: true, list: true, max: 40, help: 'Short unique code, e.g. HW-TOUR-2026.' }), f('name', 'Campaign name', 'text', { required: true, list: true, max: 190 }),
      f('kind', 'Type', 'select', { options: ['industry', 'trial'], required: true, list: true, filter: true, default: 'industry', help: '“trial” enables the 14-day free trial workspace (applications, agreements & payments, delivery, renewals, closure).' }),
      f('status', 'Status', 'select', { options: ['Draft', 'Active', 'Paused', 'Ended', 'Archived'], list: true, filter: true, default: 'Draft' }),
      f('color', 'Campaign colour', 'color', { max: 9, help: 'Used to tint the packages offered in this campaign. Leave empty for an automatic colour.' }),
      f('startDate', 'Start date', 'date', { list: true }), f('endDate', 'End date', 'date', { list: true }),
      f('industries', 'Target industries', 'tags', { help: 'Leave empty for all industries.' }), f('services', 'Services offered', 'tags'), f('channels', 'Channels', 'tags'),
      f('objective', 'Objective', 'textarea'), f('offer', 'Offer summary', 'textarea'),
      f('targetLeads', 'Target leads', 'number'), f('targetConversions', 'Target paid conversions', 'number'), f('budget', 'Campaign budget (LKR)', 'money'),
      f('trialCapacity', 'Concurrent trial capacity', 'number', { help: 'Trial campaigns only. Activation above capacity needs an authorised override.' }),
      ref('ownerId', 'Campaign owner', 'users', { list: true, filter: true }), f('notes', 'Notes', 'textarea'),
    ],
  },
  {
    key: 'training-programs', model: 'trainingProgram', label: 'Training programme', plural: 'Training programmes', module: 'company',
    permissions: { view: 'training.view', create: 'training.manage', edit: 'training.manage', delete: 'training.manage' }, search: ['title'],
    fields: [
      f('title', 'Title', 'text', { required: true, list: true, max: 190 }), f('description', 'Description', 'textarea'),
      f('audience', 'Audience', 'select', { options: ['all', 'inbound', 'outbound'], list: true, default: 'all' }),
      f('durationDays', 'Duration (days)', 'number', { required: true, list: true, default: 5 }), f('passMark', 'Quiz pass mark %', 'percent', { required: true, list: true, default: 80 }),
      f('status', 'Status', 'select', { options: ['Active', 'Draft', 'Retired'], list: true, filter: true, default: 'Active' }),
    ],
  },
  {
    key: 'training-modules', model: 'trainingModule', label: 'Training lesson', plural: 'Training lessons', module: 'company',
    permissions: { view: 'training.manage', create: 'training.manage', edit: 'training.manage', delete: 'training.manage' }, search: ['title'], defaultSort: { field: 'day', dir: 'asc' },
    fields: [
      ref('programId', 'Programme', 'training-programs', { required: true, list: true, filter: true }), f('day', 'Day', 'number', { required: true, list: true }), f('position', 'Order within day', 'number', { required: true, list: true, default: 1 }),
      f('title', 'Title', 'text', { required: true, list: true, max: 190 }), f('track', 'Track', 'select', { options: ['all', 'inbound', 'outbound'], list: true, filter: true, default: 'all' }),
      f('minutes', 'Estimated minutes', 'number', { default: 20 }), f('content', 'Lesson', 'textarea', { help: 'Plain text. Lines starting with "# " are headings, "- " are bullet points.' }),
      f('script', 'Sales script', 'textarea', { help: 'Shown with a copy button. Use [Name], [Business] placeholders.' }), f('videoUrl', 'Video link', 'url'),
      f('quiz', 'Quiz (JSON: [{"q":"…","choices":["a","b"],"correct":0,"explain":"…"}])', 'json'), f('practical', 'Practical task (submitted for manager review)', 'textarea'),
    ],
  },
  {
    key: 'pipeline-stages', model: 'pipelineStage', label: 'Pipeline stage', plural: 'Pipeline stages', module: 'sales',
    permissions: { view: 'sales.pipeline.view', create: 'admin.workflows', edit: 'admin.workflows', delete: 'admin.workflows' }, search: ['name'], defaultSort: { field: 'position', dir: 'asc' },
    fields: [f('key', 'Key', 'text', { required: true }), f('name', 'Name', 'text', { required: true, list: true }), f('position', 'Order', 'number', { required: true, list: true }), f('probability', 'Probability %', 'percent', { list: true }), f('isWon', 'Won stage', 'boolean', { list: true }), f('isLost', 'Lost stage', 'boolean', { list: true })],
  },
  {
    key: 'proposals', model: 'proposal', label: 'Proposal', plural: 'Proposals', module: 'sales',
    permissions: { view: 'proposals.manage', create: 'proposals.manage', edit: 'proposals.manage', delete: 'proposals.manage' },
    search: ['name', 'referenceNo'], defaultSort: { field: 'createdAt', dir: 'desc' },
    fields: [
      f('referenceNo', 'Reference', 'text', { list: true, readOnly: true, editOnly: true }), f('name', 'Title', 'text', { required: true, list: true }),
      ref('leadId', 'Lead', 'leads'), ref('clientId', 'Client', 'clients', { list: true, filter: true }), ref('packageId', 'Package', 'packages'),
      f('amount', 'Amount (LKR)', 'money', { list: true }), f('status', 'Status', 'select', { options: ['Draft', 'Sent', 'Accepted', 'Rejected', 'Expired'], list: true, filter: true, default: 'Draft' }),
      f('validUntil', 'Valid until', 'date'), f('proposalUrl', 'Proposal link', 'url'), f('scope', 'Scope', 'textarea'), f('paymentTerms', 'Payment terms', 'textarea'),
      f('serviceCategory', 'Service category', 'text'), f('notes', 'Notes', 'textarea'),
    ],
  },
  {
    key: 'quotations', model: 'quotation', label: 'Quotation', plural: 'Quotations', module: 'sales',
    permissions: { view: 'quotations.manage', create: 'quotations.manage', edit: 'quotations.manage', delete: 'quotations.manage' },
    search: ['number', 'title'], defaultSort: { field: 'createdAt', dir: 'desc' }, createVia: '/sales/quotations', stampUser: 'createdById',
    fields: [f('number', 'Number', 'text', { list: true, readOnly: true }), f('title', 'Title', 'text', { required: true, list: true }), ref('leadId', 'Lead', 'leads'), ref('clientId', 'Client', 'clients', { list: true }), ref('packageId', 'Package', 'packages'), f('total', 'Total', 'money', { list: true, readOnly: true }), f('status', 'Status', 'select', { options: ['Draft', 'Sent', 'Accepted', 'Rejected', 'Expired'], list: true, filter: true }), f('validUntil', 'Valid until', 'date', { list: true }), f('terms', 'Terms', 'textarea')],
  },
  {
    key: 'contracts', model: 'contract', label: 'Contract', plural: 'Contracts', module: 'sales',
    permissions: { view: 'clients.view', create: 'clients.edit', edit: 'clients.edit', delete: 'clients.edit' }, search: ['title', 'evidenceRef'],
    fields: [f('title', 'Title', 'text', { required: true, list: true }), ref('clientId', 'Client', 'clients', { list: true, filter: true }), ref('projectId', 'Project', 'projects'), f('department', 'Department', 'text'), f('startDate', 'Start', 'date', { list: true }), f('endDate', 'End', 'date', { list: true }), f('serviceFee', 'Service fee', 'money', { list: true }), f('adBudget', 'Ad budget', 'money'), f('evidenceRef', 'Agreement ref', 'text'), f('terms', 'Terms', 'textarea'), f('status', 'Status', 'select', { options: ['Draft', 'Sent', 'Signed', 'Active', 'Expired', 'Terminated'], list: true })],
  },
  {
    key: 'sales-deals', model: 'salesDeal', label: 'Deal', plural: 'Deals', module: 'sales',
    permissions: { view: 'sales.pipeline.view', create: 'sales.deals.manage', edit: 'sales.deals.manage', delete: 'sales.deals.manage' }, search: ['title'], scope: { owner: ['ownerUserId'] }, stampUser: 'ownerUserId',
    fields: [f('title', 'Title', 'text', { required: true, list: true }), ref('leadId', 'Lead', 'leads', { list: true }), ref('clientId', 'Client', 'clients'), f('value', 'Value (LKR)', 'money', { list: true }), f('probability', 'Probability %', 'percent', { list: true }), f('status', 'Status', 'select', { options: ['Open', 'Won', 'Lost'], list: true, filter: true, default: 'Open' }), f('lostReason', 'Lost reason', 'textarea'), ref('projectId', 'Project', 'projects', { readOnly: true, editOnly: true })],
  },
  {
    key: 'sales-calls', model: 'salesCall', label: 'Sales call', plural: 'Sales calls', module: 'sales',
    permissions: { view: 'sales.calls.log', create: 'sales.calls.log', edit: 'sales.calls.log', delete: 'sales.calls.review' }, search: ['notes', 'outcome'], defaultSort: { field: 'callAt', dir: 'desc' }, scope: { owner: ['userId'] }, stampUser: 'userId',
    fields: [ref('leadId', 'Lead', 'leads', { list: true }), f('callAt', 'Call time', 'datetime', { required: true, list: true }), f('duration', 'Duration (min)', 'number', { list: true }), f('outcome', 'Outcome', 'select', { options: ['Connected', 'No answer', 'Busy', 'Wrong number', 'Interested', 'Not interested', 'Follow-up'], list: true }), f('notes', 'Notes', 'textarea'), f('status', 'Review status', 'select', { options: ['Submitted', 'Accepted', 'Rejected'], list: true, readOnly: true, editOnly: true })],
  },
  {
    key: 'sales-targets', model: 'salesTarget', label: 'Sales target', plural: 'Sales targets', module: 'sales',
    permissions: { view: 'sales.pipeline.view', create: 'sales.targets.manage', edit: 'sales.targets.manage', delete: 'sales.targets.manage' }, search: [],
    fields: [ref('userId', 'Sales person', 'users', { required: true, list: true }), f('periodStart', 'From', 'date', { required: true, list: true }), f('periodEnd', 'To', 'date', { required: true, list: true }), f('metric', 'Metric', 'select', { options: ['revenue', 'deals', 'calls', 'leads'], list: true }), f('target', 'Target', 'money', { required: true, list: true })],
  },
  {
    key: 'meetings', model: 'meeting', label: 'Meeting', plural: 'Meetings', module: 'crm',
    permissions: { view: 'clients.view', create: 'clients.view', edit: 'clients.view', delete: 'clients.edit' }, search: ['title', 'location'], defaultSort: { field: 'startAt', dir: 'desc' }, scope: { owner: ['organizerId'] }, stampUser: 'organizerId',
    fields: [f('title', 'Title', 'text', { required: true, list: true }), ref('clientId', 'Client', 'clients', { list: true, filter: true }), ref('leadId', 'Lead', 'leads'), ref('projectId', 'Project', 'projects'), f('startAt', 'Starts', 'datetime', { required: true, list: true }), f('endAt', 'Ends', 'datetime', { required: true }), f('location', 'Location / link', 'text', { list: true }), f('notes', 'Minutes', 'textarea')],
  },
  {
    key: 'message-templates', model: 'messageTemplate', label: 'Message template', plural: 'Message templates', module: 'sales',
    permissions: { view: 'leads.view', create: 'sales.deals.manage', edit: 'sales.deals.manage', delete: 'sales.deals.manage' }, search: ['name', 'body'],
    fields: [f('name', 'Name', 'text', { required: true, list: true }), f('category', 'Category', 'select', { options: ['trial', 'sales', 'general'], list: true, filter: true, default: 'general' }), f('channel', 'Channel', 'select', { options: ['whatsapp', 'email', 'sms'], list: true }), f('version', 'Version', 'number', { list: true, readOnly: true, editOnly: true }), f('active', 'Active', 'boolean', { list: true, default: true }), f('body', 'Body', 'textarea', { required: true, help: 'Placeholders: {{name}}, {{business}}, {{rep}}, {{startDate}}, {{deadline}}.' })],
  },
  {
    key: 'library-items', model: 'libraryItem', label: 'Library item', plural: 'Knowledge library', module: 'company',
    permissions: { view: 'documents.view', create: 'documents.manage', edit: 'documents.manage', delete: 'documents.manage' }, search: ['name', 'body'],
    fields: [f('name', 'Title', 'text', { required: true, list: true }), f('category', 'Category', 'text', { list: true, filter: true }), ref('industryId', 'Industry', 'industries', { list: true }), f('serviceCategory', 'Service category', 'text'), f('audience', 'Audience', 'text'), f('url', 'Link', 'url'), f('body', 'Content', 'textarea')],
  },
  {
    key: 'demos', model: 'demo', label: 'Demo', plural: 'Portfolio demos', module: 'company',
    permissions: { view: 'services.view', create: 'services.manage', edit: 'services.manage', delete: 'services.manage' }, search: ['name'],
    fields: [f('name', 'Name', 'text', { required: true, list: true }), ref('industryId', 'Industry', 'industries', { list: true }), f('url', 'URL', 'url', { required: true, list: true }), f('notes', 'Notes', 'textarea')],
  },
  {
    key: 'suppliers', model: 'supplier', label: 'Supplier', plural: 'Suppliers', module: 'finance',
    permissions: { view: 'finance.view', create: 'finance.journals.post', edit: 'finance.journals.post', delete: 'finance.journals.post' }, search: ['name', 'email'], softDelete: 'archived',
    fields: [f('name', 'Name', 'text', { required: true, list: true }), f('email', 'Email', 'email', { list: true }), f('phone', 'Phone', 'phone', { list: true }), f('tin', 'TIN', 'text'), f('address', 'Address', 'textarea'), f('bankDetails', 'Bank details', 'textarea', { sensitive: 'finance.view' }), f('notes', 'Notes', 'textarea')],
  },
  // ---------------------------------------------------------------- Services
  {
    key: 'service-categories', model: 'serviceCategory', label: 'Service category', plural: 'Service categories', module: 'services',
    permissions: { view: 'services.view', create: 'services.manage', edit: 'services.manage', delete: 'services.manage' }, search: ['name'], defaultSort: { field: 'position', dir: 'asc' },
    fields: [f('name', 'Name', 'text', { required: true, list: true }), f('description', 'Description', 'textarea'), f('departmentKey', 'Department', 'text', { list: true }), f('position', 'Order', 'number'), f('active', 'Active', 'boolean', { list: true, default: true })],
  },
  {
    key: 'services', model: 'service', label: 'Service', plural: 'Services', module: 'services',
    permissions: { view: 'services.view', create: 'services.manage', edit: 'services.manage', delete: 'services.manage' }, search: ['name', 'code', 'description'], defaultSort: { field: 'name', dir: 'asc' },
    fields: [
      f('code', 'Code', 'text', { list: true }), f('name', 'Service name', 'text', { required: true, list: true }), ref('categoryId', 'Category', 'service-categories', { list: true, filter: true }),
      ref('industryId', 'Industry', 'industries', { filter: true }), f('description', 'Description', 'textarea'), f('basis', 'Basis', 'select', { options: ['one-time', 'monthly', 'weekly', 'yearly', 'hourly'], list: true }),
      f('priceType', 'Price type', 'select', { options: ['Fixed', 'From', 'Custom quote'] }), f('standardPrice', 'Standard price (LKR)', 'money', { list: true }), f('allowCustomPrice', 'Allow custom pricing', 'boolean'),
      f('durationDays', 'Estimated duration (days)', 'number'), f('deliverables', 'Deliverables', 'tags'), f('requiredRoles', 'Required team roles', 'tags'), ref('templateId', 'Default project template', 'project-templates'),
      ref('taxRateId', 'Tax', 'tax-rates'), f('isAddon', 'Optional add-on', 'boolean', { list: true }), f('terms', 'Terms & conditions', 'textarea'),
      f('status', 'Status', 'select', { options: ['Active', 'Inactive', 'Draft'], list: true, filter: true, default: 'Active' }),
    ],
  },
  {
    key: 'packages', model: 'servicePackage', label: 'Service package', plural: 'Service packages', module: 'services',
    permissions: { view: 'services.view', create: 'packages.manage', edit: 'packages.manage', delete: 'packages.manage' }, search: ['name', 'code'], defaultSort: { field: 'name', dir: 'asc' },
    fields: [
      f('code', 'Package code (automatic)', 'text', { list: true, readOnly: true }), f('name', 'Package name', 'text', { required: true, list: true }), f('kind', 'Type', 'select', { options: ['standard', 'custom', 'promotional'], list: true, filter: true, default: 'standard' }),
      ref('clientId', 'Client (custom packages)', 'clients'), ref('industryId', 'Industry', 'industries', { filter: true }), f('serviceCategory', 'Service category', 'text', { list: true }), f('tier', 'Tier', 'text', { list: true }),
      f('billingCycle', 'Billing', 'select', { options: ['one-time', 'weekly', 'monthly', 'quarterly', 'yearly'], list: true, filter: true, default: 'one-time' }), f('priceType', 'Price type', 'select', { options: ['Fixed', 'From', 'Custom quote'], default: 'Fixed' }),
      f('price', 'Price (LKR)', 'money', { list: true, default: '0' }), f('discount', 'Discount (LKR)', 'money', { default: '0' }), f('promoLabel', 'Promotion label', 'text'), f('validFrom', 'Valid from', 'date'), f('validUntil', 'Valid until', 'date'),
      f('features', 'Included features', 'textarea'), f('idealFor', 'Ideal for', 'textarea'), f('exclusions', 'Exclusions', 'textarea'), f('terms', 'Terms', 'textarea'),
      f('deliverables', 'Monthly deliverables (JSON: [{"contentTypeKey":"static_post","quantity":12}])', 'json'),
      f('status', 'Status', 'select', { options: ['Active', 'Published', 'Inactive', 'Draft'], list: true, filter: true, default: 'Active' }),
    ],
  },
  {
    key: 'subscriptions', model: 'clientSubscription', label: 'Client package', plural: 'Client packages', module: 'services',
    permissions: { view: 'clients.view', create: 'packages.manage', edit: 'packages.manage', delete: 'packages.manage' }, search: [], scope: { client: 'clientId' },
    fields: [ref('clientId', 'Client', 'clients', { required: true, list: true, filter: true }), ref('packageId', 'Package', 'packages', { required: true, list: true }), f('status', 'Status', 'select', { options: ['Active', 'Paused', 'Cancelled', 'Expired', 'Upgraded'], list: true, filter: true, default: 'Active' }), f('billingCycle', 'Billing', 'select', { options: ['one-time', 'weekly', 'monthly', 'quarterly', 'yearly'], list: true }), f('price', 'Price (LKR)', 'money', { required: true, list: true }), f('startDate', 'Start', 'date', { required: true, list: true }), f('endDate', 'End', 'date'), f('renewalDate', 'Renewal', 'date', { list: true }), f('autoRenew', 'Auto-renew reminder', 'boolean')],
  },
  {
    key: 'tax-rates', model: 'taxRate', label: 'Tax rate', plural: 'Tax rates', module: 'finance',
    permissions: { view: 'services.view', create: 'admin.settings', edit: 'admin.settings', delete: 'admin.settings' }, search: ['name'],
    fields: [f('name', 'Name', 'text', { required: true, list: true }), f('rate', 'Rate %', 'percent', { required: true, list: true }), f('accountCode', 'Ledger account', 'text', { list: true }), f('active', 'Active', 'boolean', { list: true, default: true })],
  },
  // ---------------------------------------------------------------- Projects
  {
    key: 'projects', model: 'project', label: 'Project', plural: 'Projects', module: 'projects',
    permissions: { view: 'projects.view', create: 'projects.create', edit: 'projects.edit', delete: 'projects.delete' },
    search: ['name', 'referenceNo'], defaultSort: { field: 'createdAt', dir: 'desc' }, softDelete: 'archived', createVia: '/projects',
    scope: { owner: ['managerId'], assigneeRelation: { relation: 'members', userField: 'userId' }, department: 'departmentId', client: 'clientId' },
    fields: [
      f('referenceNo', 'Project ID', 'text', { list: true, readOnly: true, editOnly: true }), f('name', 'Project name', 'text', { required: true, list: true }),
      ref('clientId', 'Client', 'clients', { list: true, filter: true }), f('projectType', 'Type', 'select', { options: PROJECT_TYPES, list: true, filter: true, required: true }),
      ref('managerId', 'Project manager', 'users', { list: true, filter: true }), ref('departmentId', 'Department', 'departments', { filter: true }), ref('packageId', 'Service package', 'packages'),
      f('description', 'Description', 'textarea'), f('objectives', 'Objectives', 'textarea'), f('scope', 'Scope', 'textarea'), f('acceptanceCriteria', 'Acceptance criteria', 'textarea'),
      f('startDate', 'Start date', 'date', { list: true }), f('dueDate', 'Deadline', 'date', { list: true }), f('contractValue', 'Contract value', 'money', { sensitive: 'projects.finance.view' }),
      f('budget', 'Estimated budget', 'money', { sensitive: 'projects.finance.view' }), f('estimatedHours', 'Estimated hours', 'number'), f('priority', 'Priority', 'select', { options: PRIORITY, list: true, filter: true, default: 'NORMAL' }),
      f('status', 'Status', 'select', { options: PROJECT_STATUS, list: true, filter: true, default: 'Planning' }), f('progress', 'Progress %', 'percent', { list: true, readOnly: true }),
      f('warrantyEndsAt', 'Warranty ends', 'date', { editOnly: true }), f('notes', 'Notes', 'textarea'),
    ],
  },
  {
    key: 'project-templates', model: 'projectTemplate', label: 'Project template', plural: 'Project templates', module: 'projects',
    permissions: { view: 'projects.view', create: 'projects.templates.manage', edit: 'projects.templates.manage', delete: 'projects.templates.manage' }, search: ['name'],
    fields: [f('name', 'Name', 'text', { required: true, list: true }), f('projectType', 'Project type', 'select', { options: PROJECT_TYPES, list: true, required: true }), ref('serviceCategoryId', 'Service category', 'service-categories', { list: true }), f('description', 'Description', 'textarea'), f('active', 'Active', 'boolean', { list: true, default: true })],
  },
  {
    key: 'project-template-tasks', model: 'projectTemplateTask', label: 'Template task', plural: 'Template tasks', module: 'projects',
    permissions: { view: 'projects.view', create: 'projects.templates.manage', edit: 'projects.templates.manage', delete: 'projects.templates.manage' }, search: ['title'], defaultSort: { field: 'position', dir: 'asc' },
    fields: [ref('templateId', 'Template', 'project-templates', { required: true, filter: true }), f('position', 'Order', 'number', { required: true, list: true }), f('phase', 'Phase', 'text', { list: true }), f('title', 'Task', 'text', { required: true, list: true }), f('roleKey', 'Role', 'text', { list: true }), f('offsetDays', 'Starts after (working days)', 'number', { list: true }), f('durationDays', 'Duration (days)', 'number', { list: true }), f('estimatedHours', 'Estimated hours', 'number', { list: true }), f('weight', 'Weight', 'number'), f('isMilestone', 'Milestone', 'boolean', { list: true }), f('requiresApproval', 'Requires approval', 'boolean')],
  },
  {
    key: 'milestones', model: 'milestone', label: 'Milestone', plural: 'Milestones', module: 'projects',
    permissions: { view: 'projects.view', create: 'projects.edit', edit: 'projects.edit', delete: 'projects.edit' }, search: ['name'], defaultSort: { field: 'dueDate', dir: 'asc' },
    fields: [ref('projectId', 'Project', 'projects', { required: true, list: true, filter: true }), f('name', 'Milestone', 'text', { required: true, list: true }), f('description', 'Deliverables', 'textarea'), f('dueDate', 'Expected completion', 'date', { list: true }), f('weight', 'Weight', 'number', { default: 1 }), f('completionRule', 'Completion conditions', 'textarea'), f('requiresApproval', 'Requires approval', 'boolean', { list: true }), f('paymentAmount', 'Milestone payment', 'money', { list: true, sensitive: 'projects.finance.view' }), f('status', 'Status', 'select', { options: ['Pending', 'In progress', 'Awaiting approval', 'Approved', 'Completed'], list: true, filter: true, readOnly: true, editOnly: true }), ref('dependsOnId', 'Depends on', 'milestones')],
  },
  {
    key: 'tasks', model: 'task', label: 'Task', plural: 'Tasks', module: 'projects',
    permissions: { view: 'projects.view', create: 'projects.tasks.edit', edit: 'projects.tasks.edit', delete: 'projects.tasks.edit' },
    search: ['title', 'referenceNo'], defaultSort: { field: 'dueDate', dir: 'asc' }, softDelete: 'archived', createVia: '/tasks',
    scope: { owner: ['createdById'], assigneeRelation: { relation: 'assignees', userField: 'userId' } },
    fields: [
      f('referenceNo', 'ID', 'text', { list: true, readOnly: true, editOnly: true }), f('title', 'Task', 'text', { required: true, list: true }), ref('projectId', 'Project', 'projects', { list: true, filter: true }),
      ref('parentId', 'Parent task', 'tasks'), ref('milestoneId', 'Milestone', 'milestones'), f('description', 'Description', 'textarea'),
      f('status', 'Status', 'select', { options: TASK_STATUS, list: true, filter: true, default: 'To do' }), f('priority', 'Priority', 'select', { options: PRIORITY, list: true, filter: true, default: 'NORMAL' }),
      f('startDate', 'Start', 'date'), f('dueDate', 'Due', 'date', { list: true }), f('estimatedHours', 'Estimated hours', 'number'), f('completionPct', 'Completion %', 'percent'), f('weight', 'Weight', 'number'),
      f('requiresApproval', 'Requires approval', 'boolean'), f('recurrenceRule', 'Repeats', 'select', { options: ['', 'daily', 'weekly', 'monthly'] }), f('tags', 'Tags', 'tags'),
    ],
  },
  {
    key: 'project-risks', model: 'projectRisk', label: 'Risk / issue', plural: 'Risks & issues', module: 'projects',
    permissions: { view: 'projects.view', create: 'projects.risks.manage', edit: 'projects.risks.manage', delete: 'projects.risks.manage' }, search: ['title'],
    fields: [ref('projectId', 'Project', 'projects', { required: true, list: true, filter: true }), f('kind', 'Kind', 'select', { options: ['risk', 'issue'], list: true, filter: true }), f('category', 'Category', 'select', { options: ['Technical', 'Client delay', 'Resource shortage', 'Budget overrun', 'Scope change', 'Other'], list: true }), f('title', 'Title', 'text', { required: true, list: true }), f('description', 'Description', 'textarea'), f('severity', 'Severity (1-5)', 'number', { list: true }), f('probability', 'Probability (1-5)', 'number', { list: true }), ref('ownerId', 'Owner', 'users', { list: true }), f('plan', 'Resolution plan', 'textarea'), f('dueDate', 'Resolve by', 'date', { list: true }), f('status', 'Status', 'select', { options: ['Open', 'Mitigating', 'Resolved', 'Closed'], list: true, filter: true })],
  },
  {
    key: 'change-requests', model: 'changeRequest', label: 'Change request', plural: 'Change requests', module: 'projects',
    permissions: { view: 'projects.view', create: 'projects.changes.manage', edit: 'projects.changes.manage', delete: 'projects.changes.manage' }, search: ['title'],
    fields: [ref('projectId', 'Project', 'projects', { required: true, list: true, filter: true }), f('title', 'Requested change', 'text', { required: true, list: true }), f('reason', 'Reason', 'textarea'), f('requestedBy', 'Requested by', 'text'), f('originalScope', 'Original scope', 'textarea'), f('additionalScope', 'Additional scope', 'textarea'), f('estimatedCost', 'Estimated cost', 'money', { list: true }), f('estimatedHours', 'Additional hours', 'number', { list: true }), f('deadlineImpactDays', 'Deadline impact (days)', 'number', { list: true }), f('internalStatus', 'Internal approval', 'select', { options: ['PENDING', 'APPROVED', 'REJECTED'], list: true, readOnly: true }), f('clientStatus', 'Client approval', 'select', { options: ['PENDING', 'APPROVED', 'REJECTED'], list: true, readOnly: true }), f('implementation', 'Implementation', 'select', { options: ['Not started', 'In progress', 'Done'], list: true })],
  },
  {
    key: 'project-checklist', model: 'projectChecklistItem', label: 'Checklist item', plural: 'Handover checklist', module: 'projects',
    permissions: { view: 'projects.view', create: 'projects.edit', edit: 'projects.edit', delete: 'projects.edit' }, search: ['title'],
    fields: [ref('projectId', 'Project', 'projects', { required: true, filter: true }), f('kind', 'Kind', 'select', { options: ['handover', 'testing', 'training', 'documentation', 'closure'], list: true, filter: true }), f('title', 'Item', 'text', { required: true, list: true }), f('done', 'Done', 'boolean', { list: true }), f('notes', 'Notes', 'textarea')],
  },
  // ---------------------------------------------------------------- Social
  {
    key: 'social-profiles', model: 'socialClientProfile', label: 'Social client account', plural: 'Social client accounts', module: 'social',
    permissions: { view: 'social.view', create: 'social.clients.manage', edit: 'social.clients.manage', delete: 'social.clients.manage' }, search: [], scope: { client: 'clientId' },
    fields: [ref('clientId', 'Client', 'clients', { required: true, list: true }), f('businessDescription', 'Business description', 'textarea'), f('targetAudience', 'Target audience', 'textarea'), f('targetLocations', 'Target locations', 'textarea'), f('objectives', 'Marketing objectives', 'textarea'), f('competitors', 'Competitors', 'textarea'), f('brandGuidelines', 'Brand guidelines', 'textarea'), f('brandColours', 'Brand colours', 'tags'), f('typography', 'Typography', 'text'), f('adLanguage', 'Advertising language', 'text'), f('monthlyBudget', 'Monthly marketing budget', 'money', { list: true }), f('adBudget', 'Advertising budget', 'money', { list: true }), ref('packageId', 'Package', 'packages'), f('timezone', 'Timezone', 'text', { default: 'Asia/Colombo' }), f('status', 'Status', 'select', { options: ['Onboarding', 'Active', 'Paused', 'Ended'], list: true, filter: true })],
  },
  {
    key: 'marketing-plans', model: 'marketingPlan', label: 'Monthly plan', plural: 'Monthly plans', module: 'social',
    permissions: { view: 'social.view', create: 'social.plans.manage', edit: 'social.plans.manage', delete: 'social.plans.manage' }, search: ['month'], defaultSort: { field: 'month', dir: 'desc' }, scope: { client: 'clientId' },
    fields: [ref('clientId', 'Client', 'clients', { required: true, list: true, filter: true }), ref('projectId', 'Project', 'projects'), f('month', 'Month (YYYY-MM)', 'text', { required: true, list: true }), f('cycleStart', 'Cycle start', 'date', { list: true }), f('weeks', 'Weeks', 'number'), f('objectives', 'Monthly objectives', 'textarea'), f('strategy', 'Campaign strategy', 'textarea'), f('contentPillars', 'Content pillars', 'tags'), f('audienceResearch', 'Audience research', 'textarea'), f('competitorResearch', 'Competitor research', 'textarea'), f('trends', 'Current market trends', 'textarea'), f('promotions', 'Promotional campaigns', 'textarea'), f('productPriorities', 'Product priorities', 'textarea'), f('postingFrequency', 'Posting frequency', 'text'), f('budget', 'Campaign budget', 'money', { list: true }), f('kpis', 'Expected KPIs', 'tags'), f('status', 'Status', 'select', { options: ['Draft', 'Submitted', 'Approved', 'Active', 'Closed'], list: true, filter: true })],
  },
  {
    key: 'campaigns', model: 'campaign', label: 'Client campaign', plural: 'Client campaigns', module: 'social',
    permissions: { view: 'social.view', create: 'social.plans.manage', edit: 'social.plans.manage', delete: 'social.plans.manage' }, search: ['name'], scope: { client: 'clientId' },
    fields: [ref('clientId', 'Client', 'clients', { required: true, list: true, filter: true }), ref('planId', 'Monthly plan', 'marketing-plans'), ref('projectId', 'Project', 'projects'), f('name', 'Campaign', 'text', { required: true, list: true }), f('objective', 'Objective', 'textarea'), f('platforms', 'Platforms', 'tags'), f('startDate', 'Start', 'date', { list: true }), f('endDate', 'End', 'date', { list: true }), f('status', 'Status', 'select', { options: ['Planned', 'Active', 'Paused', 'Completed'], list: true, filter: true })],
  },
  {
    key: 'content-types', model: 'contentType', label: 'Content type', plural: 'Content types', module: 'social',
    permissions: { view: 'social.view', create: 'admin.workflows', edit: 'admin.workflows', delete: 'admin.workflows' }, search: ['name'],
    fields: [f('key', 'Key', 'text', { required: true, list: true }), f('name', 'Name', 'text', { required: true, list: true }), f('defaultHours', 'Default hours', 'number', { list: true }), f('active', 'Active', 'boolean', { list: true, default: true })],
  },
  {
    key: 'content-items', model: 'contentItem', label: 'Content item', plural: 'Content', module: 'social',
    permissions: { view: 'social.view', create: 'social.content.create', edit: 'social.content.edit', delete: 'social.content.edit' },
    search: ['title', 'caption', 'headline'], defaultSort: { field: 'publishAt', dir: 'asc' }, softDelete: 'archived', createVia: '/social/content', stampUser: 'createdById',
    scope: { owner: ['createdById'], assigneeRelation: { relation: 'assignees', userField: 'userId' }, client: 'clientId' },
    fields: [
      f('title', 'Title', 'text', { required: true, list: true }), ref('clientId', 'Client', 'clients', { required: true, list: true, filter: true }), ref('campaignId', 'Campaign', 'campaigns', { filter: true }), ref('projectId', 'Project', 'projects'), ref('planId', 'Monthly plan', 'marketing-plans'),
      ref('contentTypeId', 'Content type', 'content-types', { required: true, list: true, filter: true }), f('platforms', 'Platforms', 'tags', { required: true, list: true }),
      f('statusKey', 'Status', 'text', { list: true, filter: true, readOnly: true }), f('objective', 'Content objective', 'textarea'), f('brief', 'Creative brief', 'textarea'),
      f('headline', 'Headline', 'text'), f('caption', 'Caption', 'textarea'), f('hashtags', 'Hashtags', 'textarea'), f('callToAction', 'Call to action', 'text'),
      f('internalDeadline', 'Internal deadline', 'datetime'), f('clientDeadline', 'Client approval deadline', 'datetime'), f('publishAt', 'Publishing date & time', 'datetime', { list: true }),
      f('priority', 'Priority', 'select', { options: PRIORITY, list: true, default: 'NORMAL' }), f('publishedUrl', 'Published URL', 'url', { readOnly: true, editOnly: true }),
    ],
  },
  {
    key: 'research', model: 'researchItem', label: 'Research', plural: 'Research', module: 'social',
    permissions: { view: 'social.view', create: 'social.research.edit', edit: 'social.research.edit', delete: 'social.research.edit' }, search: ['title', 'summary'], defaultSort: { field: 'createdAt', dir: 'desc' }, scope: { owner: ['authorId'] }, stampUser: 'authorId',
    fields: [ref('clientId', 'Client', 'clients', { list: true, filter: true }), ref('campaignId', 'Campaign', 'campaigns'), f('kind', 'Research type', 'select', { options: ['Competitor analysis', 'Industry research', 'Audience analysis', 'Viral trends', 'Seasonal opportunities', 'Campaign references', 'Content inspiration', 'Customer pain points', 'Product research', 'Marketing angles'], required: true, list: true, filter: true }), f('title', 'Title', 'text', { required: true, list: true }), f('summary', 'Summary', 'textarea'), f('findings', 'Findings', 'textarea'), f('angles', 'Recommended marketing angles', 'textarea'), f('sourceUrls', 'Source URLs', 'tags'), f('validUntil', 'Valid until', 'date', { list: true }), f('status', 'Status', 'select', { options: ['Draft', 'Submitted', 'Approved', 'Rejected', 'Expired'], list: true, filter: true, readOnly: true, editOnly: true })],
  },
  {
    key: 'ad-campaigns', model: 'adCampaign', label: 'Ad budget', plural: 'Advertising budgets', module: 'social',
    permissions: { view: 'social.view', create: 'social.ads.manage', edit: 'social.ads.manage', delete: 'social.ads.manage' }, search: ['name'], scope: { client: 'clientId' },
    fields: [ref('clientId', 'Client', 'clients', { required: true, list: true, filter: true }), ref('campaignId', 'Campaign', 'campaigns'), f('name', 'Ad / campaign name', 'text', { required: true, list: true }), f('platform', 'Platform', 'select', { options: ['facebook', 'instagram', 'meta', 'tiktok', 'linkedin', 'google', 'other'], list: true, filter: true }), f('objective', 'Objective', 'text'), f('fundingSource', 'Funded by', 'select', { options: ['client', 'company'], list: true, filter: true }), f('month', 'Month (YYYY-MM)', 'text', { list: true }), f('allocated', 'Allocated budget', 'money', { list: true }), f('startDate', 'Start', 'date'), f('endDate', 'End', 'date'), f('status', 'Status', 'select', { options: ['Planned', 'Active', 'Paused', 'Completed'], list: true })],
  },
  {
    key: 'ad-metrics', model: 'adMetric', label: 'Performance metric', plural: 'Performance metrics', module: 'social',
    permissions: { view: 'social.view', create: 'social.ads.manage', edit: 'social.ads.manage', delete: 'social.ads.manage' }, search: [], defaultSort: { field: 'date', dir: 'desc' }, stampUser: 'enteredById',
    fields: [ref('adCampaignId', 'Ad budget', 'ad-campaigns', { list: true, filter: true }), ref('contentItemId', 'Content item', 'content-items'), f('date', 'Date', 'date', { required: true, list: true }), f('source', 'Source', 'select', { options: ['MANUAL', 'ESTIMATED'], list: true, default: 'MANUAL', help: 'API rows are created by integrations only.' }), f('spend', 'Spend', 'money', { list: true }), f('reach', 'Reach', 'number', { list: true }), f('impressions', 'Impressions', 'number', { list: true }), f('engagement', 'Engagement', 'number'), f('clicks', 'Clicks', 'number', { list: true }), f('leads', 'Leads', 'number', { list: true }), f('whatsapp', 'WhatsApp enquiries', 'number'), f('conversions', 'Conversions', 'number'), f('revenue', 'Verified revenue', 'money')],
  },
  {
    key: 'social-accounts', model: 'socialAccount', label: 'Connected account', plural: 'Connected social accounts', module: 'social',
    permissions: { view: 'social.view', create: 'admin.integrations', edit: 'admin.integrations', delete: 'admin.integrations' }, search: ['name'],
    fields: [ref('clientId', 'Client', 'clients', { required: true, list: true }), f('platform', 'Platform', 'select', { options: ['facebook', 'instagram', 'linkedin', 'tiktok', 'other'], required: true, list: true }), f('name', 'Page / account name', 'text', { required: true, list: true }), f('externalId', 'Page / account ID', 'text', { list: true }), f('publishMode', 'Publishing', 'select', { options: ['manual', 'api'], list: true, default: 'manual' }), f('status', 'Status', 'select', { options: ['Active', 'Disconnected'], list: true })],
  },
  {
    key: 'prompt-templates', model: 'promptTemplate', label: 'Prompt template', plural: 'Prompt templates', module: 'social',
    permissions: { view: 'social.ai.use', create: 'admin.integrations', edit: 'admin.integrations', delete: 'admin.integrations' }, search: ['name', 'key'],
    fields: [f('key', 'Key', 'text', { required: true, list: true }), f('name', 'Name', 'text', { required: true, list: true }), f('purpose', 'Purpose', 'select', { options: ['research', 'strategy', 'concept', 'caption', 'script', 'design_prompt'], required: true, list: true }), f('template', 'Template', 'textarea', { required: true, help: 'Placeholders: {{client}}, {{brief}}, {{audience}}, {{platform}}, {{research}}' }), f('active', 'Active', 'boolean', { list: true, default: true })],
  },
  // ---------------------------------------------------------------- People
  {
    key: 'departments', model: 'department', label: 'Department', plural: 'Departments', module: 'company',
    permissions: { view: 'employees.view', create: 'departments.manage', edit: 'departments.manage', delete: 'departments.manage' }, search: ['name', 'code'], softDelete: 'active',
    fields: [f('name', 'Name', 'text', { required: true, list: true }), f('code', 'Code', 'text', { list: true }), ref('headId', 'Head', 'employees', { list: true }), ref('parentId', 'Parent department', 'departments', { list: true })],
  },
  {
    key: 'employees', model: 'employee', label: 'Employee', plural: 'Employees', module: 'company',
    permissions: { view: 'employees.view', create: 'employees.manage', edit: 'employees.manage', delete: 'employees.manage' }, search: ['name', 'employeeNo', 'email'], softDelete: 'archived', defaultSort: { field: 'name', dir: 'asc' },
    scope: { owner: ['userId'], department: 'departmentId' },
    fields: [
      f('employeeNo', 'Employee ID', 'text', { list: true, readOnly: true, editOnly: true, help: 'Generated automatically (DP-EMP-0001, DP-EMP-0002, …).' }), f('name', 'Name', 'text', { required: true, list: true }), ref('userId', 'System user', 'users'),
      f('email', 'Email', 'email', { list: true }), f('phone', 'Phone', 'phone'), f('designation', 'Designation', 'text', { list: true }),
      f('employmentType', 'Employment type', 'select', { options: EMPLOYMENT, list: true, filter: true, required: true }), ref('departmentId', 'Department', 'departments', { list: true, filter: true }),
      ref('reportsToId', 'Reporting manager', 'employees'), f('startDate', 'Start date', 'date'), f('probationEnd', 'Probation ends', 'date'), f('endDate', 'End date', 'date'),
      f('status', 'Status', 'select', { options: ['Active', 'Probation', 'On leave', 'Offboarding', 'Former'], list: true, filter: true, default: 'Active' }),
      f('skills', 'Skills', 'tags'), f('commissionRate', 'Commission %', 'percent', { sensitive: 'employees.private' }), f('notes', 'Notes', 'textarea'),
    ],
  },
  {
    key: 'employee-private', model: 'employeePrivate', label: 'Private details', plural: 'Private details', module: 'company',
    permissions: { view: 'employees.private', create: 'employees.private', edit: 'employees.private' }, search: [],
    fields: [ref('employeeId', 'Employee', 'employees', { required: true, list: true }), f('legalName', 'Legal name', 'text', { list: true }), f('nic', 'NIC', 'text'), f('birthDate', 'Birth date', 'date'), f('address', 'Address', 'textarea'), f('emergencyName', 'Emergency contact', 'text'), f('emergencyRel', 'Relationship', 'text'), f('emergencyPhone', 'Emergency phone', 'phone'), f('education', 'Education', 'textarea'), f('experience', 'Experience', 'textarea'), f('languages', 'Languages', 'text'), f('bankName', 'Bank', 'text'), f('bankBranch', 'Branch', 'text'), f('accountName', 'Account name', 'text'), f('accountNumber', 'Account number', 'text'), f('bankDetails', 'Bank details (legacy)', 'textarea'), f('epfNumber', 'EPF number', 'text'), f('baseSalary', 'Base salary', 'money')],
  },
  {
    key: 'work-schedules', model: 'workSchedule', label: 'Work schedule', plural: 'Work schedules', module: 'time',
    permissions: { view: 'time.view_team', create: 'attendance.manage', edit: 'attendance.manage', delete: 'attendance.manage' }, search: [],
    fields: [ref('employeeId', 'Employee', 'employees', { required: true, list: true, filter: true }), f('effectiveFrom', 'Effective from', 'date', { required: true, list: true }), f('weekdays', 'Working weekdays (1=Mon … 7=Sun)', 'tags', { required: true, list: true }), f('startTime', 'Start (HH:MM)', 'text', { list: true }), f('endTime', 'End (HH:MM)', 'text', { list: true }), f('breakMinutes', 'Break minutes', 'number'), f('dailyMinutes', 'Daily target minutes', 'number', { list: true }), f('workMode', 'Work mode', 'select', { options: ['Fixed hours', 'Flexible daily target'], list: true })],
  },
  {
    key: 'leave-types', model: 'leaveType', label: 'Leave type', plural: 'Leave types', module: 'company',
    permissions: { view: 'leave.request', create: 'employees.manage', edit: 'employees.manage', delete: 'employees.manage' }, search: ['name'],
    fields: [f('name', 'Name', 'text', { required: true, list: true }), f('annualDays', 'Days per year', 'number', { list: true }), f('paid', 'Paid', 'boolean', { list: true }), f('active', 'Active', 'boolean', { list: true, default: true })],
  },
  {
    key: 'leave-requests', model: 'leaveRequest', label: 'Leave request', plural: 'Leave', module: 'company',
    permissions: { view: 'leave.request', create: 'leave.request', edit: 'leave.request' }, search: ['reason'], defaultSort: { field: 'startDate', dir: 'desc' }, createVia: '/time/leave', readOnly: true,
    fields: [ref('employeeId', 'Employee', 'employees', { list: true, filter: true }), ref('leaveTypeId', 'Leave type', 'leave-types', { required: true, list: true }), f('startDate', 'From', 'date', { required: true, list: true }), f('endDate', 'To', 'date', { required: true, list: true }), f('days', 'Days', 'number', { list: true, readOnly: true }), f('reason', 'Reason', 'textarea'), f('status', 'Status', 'select', { options: ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'], list: true, filter: true, readOnly: true })],
  },
  {
    key: 'holidays', model: 'holiday', label: 'Holiday', plural: 'Holidays', module: 'company',
    permissions: { view: 'dashboard.view', create: 'attendance.manage', edit: 'attendance.manage', delete: 'attendance.manage' }, search: ['name'], defaultSort: { field: 'date', dir: 'asc' },
    fields: [f('date', 'Date', 'date', { required: true, list: true }), f('name', 'Name', 'text', { required: true, list: true })],
  },
  {
    key: 'employee-reviews', model: 'employeeReview', label: 'Review', plural: 'Employee reviews', module: 'company',
    permissions: { view: 'employees.manage', create: 'employees.manage', edit: 'employees.manage', delete: 'employees.manage' }, search: ['period'], stampUser: 'reviewerId',
    fields: [ref('employeeId', 'Employee', 'employees', { required: true, list: true, filter: true }), f('period', 'Period', 'text', { required: true, list: true }), f('rating', 'Overall (1-5)', 'number', { list: true }), f('quality', 'Quality (1-5)', 'number', { list: true }), f('strengths', 'Strengths', 'textarea'), f('improvements', 'Improvements', 'textarea')],
  },
  {
    key: 'employee-checklist', model: 'employeeChecklistItem', label: 'On/offboarding item', plural: 'On/offboarding', module: 'company',
    permissions: { view: 'employees.manage', create: 'employees.manage', edit: 'employees.manage', delete: 'employees.manage' }, search: ['title'],
    fields: [ref('employeeId', 'Employee', 'employees', { required: true, list: true, filter: true }), f('kind', 'Kind', 'select', { options: ['onboarding', 'offboarding'], list: true, filter: true }), f('title', 'Item', 'text', { required: true, list: true }), f('done', 'Done', 'boolean', { list: true })],
  },
  {
    key: 'courses', model: 'course', label: 'Training course', plural: 'Training', module: 'company',
    permissions: { view: 'documents.view', create: 'employees.manage', edit: 'employees.manage', delete: 'employees.manage' }, search: ['title'],
    fields: [f('title', 'Title', 'text', { required: true, list: true }), f('videoUrl', 'Video', 'url'), f('material', 'Material', 'textarea'), f('question', 'Check question', 'textarea'), f('choices', 'Choices', 'tags'), f('correct', 'Correct choice index', 'number'), f('practical', 'Practical task', 'textarea'), f('status', 'Status', 'select', { options: ['Active', 'Draft', 'Retired'], list: true })],
  },
  {
    key: 'policies', model: 'companyPolicy', label: 'Policy', plural: 'Company policies', module: 'company',
    permissions: { view: 'documents.view', create: 'admin.settings', edit: 'admin.settings', delete: 'admin.settings' }, search: ['title'],
    fields: [f('title', 'Title', 'text', { required: true, list: true }), f('body', 'Policy', 'textarea'), f('settings', 'Settings (JSON)', 'json'), f('enabled', 'Enabled', 'boolean', { list: true })],
  },
  {
    key: 'labour-rates', model: 'labourRate', label: 'Labour rate', plural: 'Labour rates', module: 'time',
    permissions: { view: 'time.rates.manage', create: 'time.rates.manage', edit: 'time.rates.manage', delete: 'time.rates.manage' }, search: [], defaultSort: { field: 'effectiveFrom', dir: 'desc' },
    fields: [ref('employeeId', 'Employee', 'employees', { required: true, list: true, filter: true }), f('effectiveFrom', 'Effective from', 'date', { required: true, list: true }), f('hourlyCost', 'Hourly cost', 'money', { required: true, list: true }), f('internalRate', 'Internal project rate', 'money', { list: true }), f('billingRate', 'Client billing rate', 'money', { list: true }), f('overtimeMultiplier', 'Overtime multiplier', 'number', { list: true, default: '1.5' })],
  },
  // ---------------------------------------------------------------- Finance (reads + safe edits)
  {
    key: 'accounts', model: 'account', label: 'Account', plural: 'Chart of accounts', module: 'finance',
    permissions: { view: 'finance.view', create: 'finance.journals.post', edit: 'finance.journals.post' }, search: ['code', 'name'], defaultSort: { field: 'code', dir: 'asc' }, softDelete: 'active',
    fields: [f('code', 'Code', 'text', { required: true, list: true }), f('name', 'Name', 'text', { required: true, list: true }), f('type', 'Type', 'select', { options: ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'], required: true, list: true, filter: true }), f('isBank', 'Cash / bank', 'boolean', { list: true }), f('active', 'Active', 'boolean', { list: true, default: true }), f('details', 'Details', 'textarea')],
  },
  {
    key: 'invoices', model: 'invoice', label: 'Invoice', plural: 'Invoices', module: 'finance', readOnly: true, createVia: '/finance/invoices',
    permissions: { view: 'finance.view' }, search: ['number', 'description'], defaultSort: { field: 'issueDate', dir: 'desc' }, scope: { client: 'clientId' },
    fields: [f('number', 'Number', 'text', { list: true }), ref('clientId', 'Client', 'clients', { list: true, filter: true }), ref('projectId', 'Project', 'projects', { filter: true }), f('issueDate', 'Issued', 'date', { list: true }), f('dueDate', 'Due', 'date', { list: true }), f('total', 'Total', 'money', { list: true }), f('status', 'Status', 'select', { options: ['DRAFT', 'PRO_FORMA', 'ISSUED', 'PARTIAL', 'PAID', 'VOID'], list: true, filter: true }), f('description', 'Description', 'textarea')],
  },
  {
    key: 'journals', model: 'journal', label: 'Journal', plural: 'Journals', module: 'finance', readOnly: true, createVia: '/finance/journals',
    permissions: { view: 'finance.view' }, search: ['number', 'description', 'reference'], defaultSort: { field: 'entryDate', dir: 'desc' },
    fields: [f('number', 'Number', 'text', { list: true }), f('entryDate', 'Date', 'date', { list: true }), f('kind', 'Kind', 'text', { list: true, filter: true }), f('description', 'Description', 'textarea', { list: true }), f('reference', 'Reference', 'text', { list: true }), f('originalAmount', 'Amount', 'money', { list: true })],
  },
  {
    key: 'expenses', model: 'expense', label: 'Expense', plural: 'Expenses & claims', module: 'finance', readOnly: true, createVia: '/finance/expenses',
    permissions: { view: 'finance.expenses.submit' }, search: ['description'], defaultSort: { field: 'expenseDate', dir: 'desc' }, scope: { owner: ['submittedById'] },
    fields: [f('kind', 'Kind', 'select', { options: ['expense', 'claim', 'contractor', 'advertising', 'purchase'], list: true, filter: true }), f('expenseDate', 'Date', 'date', { list: true }), f('description', 'Description', 'text', { list: true }), ref('accountId', 'Expense account', 'accounts'), ref('supplierId', 'Supplier', 'suppliers'), ref('projectId', 'Project', 'projects', { filter: true }), f('amount', 'Amount', 'money', { list: true }), f('status', 'Approval', 'select', { options: ['PENDING', 'APPROVED', 'REJECTED'], list: true, filter: true }), f('paymentStatus', 'Payment', 'select', { options: ['unpaid', 'paid'], list: true })],
  },
  {
    key: 'cheques', model: 'cheque', label: 'Cheque', plural: 'Cheques', module: 'finance', readOnly: true, createVia: '/finance/cheques',
    permissions: { view: 'finance.cheques.manage' }, search: ['number', 'payee'], defaultSort: { field: 'chequeDate', dir: 'desc' },
    fields: [f('number', 'Cheque no.', 'text', { list: true }), f('bankAccountCode', 'Bank account', 'text', { list: true }), f('payee', 'Payee', 'text', { list: true }), f('chequeDate', 'Cheque date', 'date', { list: true }), f('amount', 'Amount', 'money', { list: true }), f('status', 'Status', 'text', { list: true, filter: true })],
  },
  {
    key: 'payslips', model: 'payslip', label: 'Payslip', plural: 'Payroll', module: 'finance', readOnly: true, createVia: '/finance/payroll',
    permissions: { view: 'finance.payroll.view' }, search: ['period'], defaultSort: { field: 'period', dir: 'desc' }, scope: { owner: [] },
    fields: [ref('employeeId', 'Employee', 'employees', { list: true, filter: true }), f('period', 'Period', 'text', { list: true }), f('gross', 'Gross', 'money', { list: true }), f('net', 'Net', 'money', { list: true }), f('status', 'Status', 'text', { list: true })],
  },
  {
    key: 'team-fees', model: 'teamFee', label: 'Team fee', plural: 'Team fees', module: 'finance', readOnly: true, createVia: '/finance/team-payments',
    permissions: { view: 'finance.team_payments.manage' }, search: ['title'],
    fields: [ref('employeeId', 'Payee', 'employees', { list: true }), f('title', 'Title', 'text', { list: true }), f('kind', 'Kind', 'text', { list: true }), f('gross', 'Amount', 'money', { list: true }), f('status', 'Status', 'text', { list: true })],
  },
  {
    key: 'team-payments', model: 'teamPayment', label: 'Payment advice', plural: 'Payment advices', module: 'finance', readOnly: true, createVia: '/finance/team-payments',
    permissions: { view: 'finance.team_payments.manage' }, search: ['number'], defaultSort: { field: 'paymentDate', dir: 'desc' },
    fields: [f('number', 'Number', 'text', { list: true }), ref('employeeId', 'Payee', 'employees', { list: true }), f('kind', 'Kind', 'text', { list: true }), f('paymentDate', 'Date', 'date', { list: true }), f('amount', 'Amount', 'money', { list: true })],
  },
  {
    key: 'commission-agreements', model: 'commissionAgreement', label: 'Commission agreement', plural: 'Commission agreements', module: 'finance',
    permissions: { view: 'finance.team_payments.manage', create: 'finance.team_payments.manage', edit: 'finance.team_payments.manage' }, search: ['title'],
    fields: [ref('employeeId', 'Employee', 'employees', { required: true, list: true }), ref('projectId', 'Project', 'projects'), f('title', 'Title', 'text', { required: true, list: true }), f('purpose', 'Purpose', 'text', { required: true, list: true }), f('basis', 'Basis amount', 'money', { required: true, list: true }), f('rateBp', 'Rate (basis points, 5000 = 50%)', 'number', { required: true, list: true }), f('rule', 'Release rule', 'text'), f('effectiveDate', 'Effective', 'date'), f('notes', 'Notes', 'textarea'), f('status', 'Status', 'text', { list: true, readOnly: true })],
  },
  {
    key: 'billing-schedules', model: 'billingSchedule', label: 'Billing schedule', plural: 'Billing schedules', module: 'finance',
    permissions: { view: 'finance.view', create: 'finance.invoices.manage', edit: 'finance.invoices.manage' }, search: ['title'], createVia: '/finance/billing-schedules', readOnly: true,
    fields: [f('title', 'Title', 'text', { list: true }), ref('clientId', 'Client', 'clients', { list: true }), ref('projectId', 'Project', 'projects', { list: true }), f('basis', 'Total', 'money', { list: true }), f('status', 'Status', 'text', { list: true })],
  },
  {
    key: 'financial-periods', model: 'financialPeriod', label: 'Financial period', plural: 'Financial periods', module: 'finance',
    permissions: { view: 'finance.view', create: 'finance.periods.close', edit: 'finance.periods.close' }, search: ['name'], defaultSort: { field: 'startDate', dir: 'desc' },
    fields: [f('name', 'Name', 'text', { required: true, list: true }), f('startDate', 'Start', 'date', { required: true, list: true }), f('endDate', 'End', 'date', { required: true, list: true }), f('status', 'Status', 'select', { options: ['open', 'closed'], list: true, readOnly: true })],
  },
  // ---------------------------------------------------------------- Admin
  {
    key: 'escalation-rules', model: 'escalationRule', label: 'Escalation rule', plural: 'Escalation rules', module: 'admin',
    permissions: { view: 'admin.workflows', create: 'admin.workflows', edit: 'admin.workflows', delete: 'admin.workflows' }, search: ['eventType'],
    fields: [f('eventType', 'Event', 'select', { options: ['task_overdue', 'approval_overdue', 'timesheet_unsubmitted', 'invoice_overdue', 'publish_failed'], required: true, list: true }), f('afterMinutes', 'Escalate after (minutes)', 'number', { required: true, list: true }), f('notifyRoleKey', 'Notify role', 'text', { list: true }), f('notifyManager', 'Notify manager', 'boolean', { list: true }), f('active', 'Active', 'boolean', { list: true, default: true })],
  },
  {
    key: 'folders', model: 'folder', label: 'Folder', plural: 'Folders', module: 'company',
    permissions: { view: 'documents.view', create: 'documents.manage', edit: 'documents.manage', delete: 'documents.manage' }, search: ['title'],
    fields: [f('title', 'Title', 'text', { required: true, list: true }), ref('parentId', 'Parent folder', 'folders', { list: true }), f('scope', 'Scope', 'select', { options: ['Company', 'Department', 'Private', 'HR'], list: true }), f('status', 'Status', 'select', { options: ['Active', 'Trashed'], list: true })],
  },
];

export const RESOURCE_MAP: Record<string, ResourceDef> = Object.fromEntries(RESOURCES.map((r) => [r.key, r]));

// ---------------------------------------------------------------- Zod
const decimalString = z.union([z.string(), z.number()]).transform((v) => String(v).trim().replace(/,/g, '')).refine((v) => /^-?\d{1,15}(\.\d{1,2})?$/.test(v), 'Enter an amount with at most two decimals.');
const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');
const dateTimeString = z.string().refine((v) => !isNaN(Date.parse(v)), 'Enter a valid date and time.');

function fieldSchema(fd: FieldDef): z.ZodTypeAny {
  let s: z.ZodTypeAny;
  switch (fd.type) {
    case 'text': case 'textarea': case 'phone': case 'color': s = z.string().trim().max(fd.max ?? (fd.type === 'textarea' ? 20000 : 255)); break;
    case 'email': s = z.string().trim().email('Enter a valid email.').max(190); break;
    case 'url': s = z.string().trim().url('Enter a full URL including https://').max(255); break;
    case 'number': s = z.coerce.number().finite(); break;
    case 'percent': s = z.coerce.number().min(0).max(100); break;
    case 'money': s = decimalString; break;
    case 'date': s = dateString; break;
    case 'datetime': s = dateTimeString; break;
    case 'boolean': s = z.coerce.boolean(); break;
    case 'select': s = fd.options ? z.enum(fd.options as [string, ...string[]]) : z.string(); break;
    case 'ref': s = z.coerce.number().int().positive(); break;
    case 'tags': s = z.array(z.union([z.string().max(255), z.number()])).max(200); break;
    case 'json': s = z.any(); break;
  }
  if (!fd.required) {
    // Empty strings from forms mean "no value".
    s = z.preprocess((v) => (v === '' || v === undefined ? null : v), s.nullable());
  }
  return s;
}

/** Zod schema for create (required enforced) or update (all optional). Read-only fields are stripped. */
export function buildSchema(def: ResourceDef, mode: 'create' | 'update'): z.ZodObject<Record<string, z.ZodTypeAny>> {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const fd of def.fields) {
    if (fd.readOnly) continue;
    const s = fieldSchema(fd);
    shape[fd.name] = mode === 'update' || !fd.required ? s.optional() : s;
  }
  return z.object(shape).strict();
}
