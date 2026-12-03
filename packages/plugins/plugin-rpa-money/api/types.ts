export interface Me {
  userId: string;
  displayName: string;
  memberships: Array<{
    ledgerId: string;
    ledgerName: string;
    role: 'admin' | 'member';
    status: 'pending' | 'active' | 'disabled';
  }>;
}

export interface PublicSettings {
  oidcEnabled: true;
  localAuthEnabled: false;
}

export interface Csrf {
  token: string;
}
export interface Health {
  status: 'ok' | 'ready';
}
export interface Problem {
  type: string;
  title: string;
  status: number;
  code: string;
  requestId: string;
  fieldErrors?: Array<{ field: string; code: string; message: string }>;
}

export type Split =
  | { mode: 'equal'; roundingUnit: 1 | 1000 | 10000; pinnedAmountsVnd?: Record<string, string> }
  | { mode: 'fixed'; fixedPerPersonVnd: string }
  | { mode: 'custom'; amountsVnd: Record<string, string> };

export interface ExpenseInput {
  payerId: string;
  title: string;
  detail?: string;
  occurredAt: string;
  category: 'Ăn uống' | 'Cà phê' | 'Bia' | 'Sinh nhật' | 'Khác';
  totalVnd: string;
  participantIds: string[];
  split: Split;
}

export interface ExpenseCreate extends ExpenseInput {
  id: string;
}

export interface SplitPreview {
  totalVnd: string;
  allocations: Array<{ userId: string; amountVnd: string }>;
}

export interface Expense extends ExpenseCreate {
  detail: string;
  creatorId: string;
  revision: number;
  source: 'manual' | 'vpbank_meal' | 'legacy';
  createdAt: string;
  updatedAt: string;
  allocations: Array<{
    userId: string;
    amountVnd: string;
    paid: boolean;
    paidAt: string | null;
    confirmedBy: string | null;
  }>;
}

export interface MembersPage {
  items: Array<{
    userId: string;
    displayName: string;
    role: 'member' | 'admin';
    status: 'pending' | 'active' | 'disabled';
    isTemporary: boolean;
    assignedToUserId: string | null;
    revision: number;
  }>;
  nextCursor: string | null;
}

export interface ExpensesPage {
  items: Expense[];
  nextCursor: string | null;
}
export interface AssignmentInput {
  targetUserId: string;
}
export interface ImportInput {
  externalKey: string;
  occurredAt: string;
  amountVnd: string;
  recipient: string;
  memo?: string;
}
export interface ImportResult {
  importId: string;
  expenseId: string;
  status: 'posted';
  replayed: boolean;
}
export interface ImportStatus {
  importId: string;
  source: 'vpbank_meal';
  expenseId: string | null;
  occurredAt: string | null;
  receivedAt: string;
  status: 'posted' | 'review' | 'failed';
  failureCode: string | null;
}
export interface ImportsPage {
  items: ImportStatus[];
  nextCursor: string | null;
}
export interface AuditEvent {
  id: string;
  actorId: string | null;
  action: string;
  targetId: string | null;
  occurredAt: string;
  requestId: string;
}
export interface AuditPage {
  items: AuditEvent[];
  nextCursor: string | null;
}
export interface MemberUpdate {
  status: 'active' | 'disabled';
}
export interface TemporaryMemberInput {
  displayName: string;
}
export interface BankProfileInput {
  bankBin: string;
  accountNumber: string;
}
export interface BankProfile {
  ownerId: string;
  bankBin: string;
  maskedAccountNumber: string;
  revision: number;
  updatedAt: string;
}
export interface QrInput {
  creditorId: string;
  fromDate: string;
  toDate: string;
  expectedTotalVnd: string;
  expectedProfileRevision?: number;
}
export interface QrQuote {
  creditorId: string;
  totalVnd: string;
  vietQrPayload: string;
  profileRevision: number;
  nameVerified: false;
  expiresAt: string;
}
export interface AssignmentConflict {
  expenseId: string;
  reason: 'allocation_overlap' | 'pin_overlap' | 'both' | 'paid_self_allocation';
}
export interface AssignmentPreview extends AssignmentInput {
  sourceId: string;
  noteCount: number;
  archivedNoteCount: number;
  affectedExpenseIds: string[];
  allocationTotalVnd: string;
  paidAllocationTotalVnd: string;
  conflicts: AssignmentConflict[];
  canAssign: boolean;
}
export interface AssignmentResult {
  assignment: AssignmentPreview;
  updatedExpenseCount: number;
}
export interface PaymentInput {
  paid: boolean;
}
export interface DebtItem {
  expenseId: string;
  revision: number;
  amountVnd: string;
  occurredAt: string;
}
export interface DebtGroup {
  counterpartyId: string;
  totalVnd: string;
  items: DebtItem[];
}
export interface Balances {
  subjectId: string;
  payableVnd: string;
  receivableVnd: string;
  toPay: DebtGroup[];
  toReceive: DebtGroup[];
}
export interface BatchInput {
  debtorId: string;
  items: Array<{ expenseId: string; revision: number }>;
}
export interface BatchItem {
  expenseId: string;
  amountVnd: string;
  title: string;
  occurredAt: string;
  status: 'paid' | 'failed' | 'pending';
  appliedRevision: number | null;
}
export interface Batch {
  id: string;
  debtorId: string;
  actorId: string;
  createdAt: string;
  status: 'completed' | 'legacy_partial';
  totalVnd: string;
  succeededVnd: string;
  items: BatchItem[];
}
export interface BatchesPage {
  items: Batch[];
  nextCursor: string | null;
}
export interface ReportMetrics {
  expenseTotalVnd: string;
  allocatedVnd: string;
  advancedVnd: string;
  confirmedVnd: string;
  payableVnd: string | null;
  receivableVnd: string | null;
}
export interface Report extends ReportMetrics {
  fromDate: string;
  toDate: string;
  subjectId: string | null;
  byDay: Array<ReportMetrics & { date: string }>;
  byCategory: Array<ReportMetrics & { category: ExpenseInput['category'] }>;
}
