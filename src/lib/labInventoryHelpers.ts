// src/lib/labInventoryHelpers.ts
import { supabase } from './supabaseClient';
import {
  AcademicLevel,
  BranchRow,
  fetchAllPages,
  fetchByIdsChunked,
  formatBranchLabel,
  isMissingColumnError,
  isMissingRelationError,
  PostgrestErrorLike,
  resolveRecordBranch,
} from './adminHelpers';
import { sanitizeErrorMessage, sanitizeText } from './security';

export type SystemStatus = 'WORKING' | 'NOT_WORKING';
export type InternetStatus = 'AVAILABLE' | 'NOT_AVAILABLE';
export type StatusSource = 'MANUAL' | 'TELEMETRY';

export type ComputerFilterKey =
  | 'ALL'
  | 'WORKING'
  | 'NOT_WORKING'
  | 'INTERNET_AVAILABLE'
  | 'INTERNET_NOT_AVAILABLE';

export interface LabComputerRow {
  id: string;
  lab_id: string;
  pc_number: string;
  computer_name: string | null;
  asset_id: string | null;
  configuration: string | null;
  system_status: SystemStatus;
  internet_status: InternetStatus;
  remarks: string | null;
  status_source: StatusSource;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface AllocatedLabInfo {
  allocationId: string;
  id: string;
  name: string;
  lab_code: string | null;
  location: string | null;
  department: string | null;
  branch_id: string | null;
  academic_level: AcademicLevel | null;
  branchLabel: string;
  notes: string | null;
  totalSystems: number;
}

export interface LabInventoryStats {
  total: number;
  working: number;
  notWorking: number;
  internetAvailable: number;
  internetNotAvailable: number;
}

export interface CreateLabComputerInput {
  lab_id: string;
  pc_number: string;
  computer_name?: string | null;
  asset_id?: string | null;
  configuration?: string | null;
  system_status?: SystemStatus;
  internet_status?: InternetStatus;
  remarks?: string | null;
}

export interface UpdateLabComputerInput {
  pc_number?: string;
  computer_name?: string | null;
  asset_id?: string | null;
  configuration?: string | null;
  system_status?: SystemStatus;
  internet_status?: InternetStatus;
  remarks?: string | null;
}

export const LAB_SYSTEMS_MIGRATION_FILE = 'supabase/migrations/035_lab_computers_inventory.sql';

export const COMMON_PC_REMARKS: readonly string[] = [
  'Keyboard not working.',
  'Mouse damaged.',
  'Monitor issue.',
  'Windows boot issue.',
  'LAN cable disconnected.',
  'Internet connectivity issue.',
];

const LAB_COMPUTER_COLUMNS =
  'id,lab_id,pc_number,computer_name,asset_id,configuration,system_status,internet_status,remarks,status_source,created_by,updated_by,created_at,updated_at';

/** Normalizes a PC number to match PostgreSQL trigger formatting cleanly. */
export function normalizePcNumber(raw: string): string {
  return sanitizeText(raw, 50).replace(/\s+/g, ' ');
}

/** Validates PC number input prior to submitting to Supabase. */
export function validatePcNumberInput(raw: string): { valid: boolean; value: string; error?: string } {
  const cleaned = normalizePcNumber(raw);
  if (!cleaned) {
    return { valid: false, value: '', error: 'PC / System Number is required.' };
  }
  if (cleaned.length > 50) {
    return { valid: false, value: cleaned, error: 'PC / System Number must be 50 characters or fewer.' };
  }
  if (/[<>]/.test(cleaned)) {
    return { valid: false, value: cleaned, error: 'PC / System Number contains disallowed characters.' };
  }
  return { valid: true, value: cleaned };
}

/** Suggests the next non-colliding PC number for a laboratory based on existing inventory. */
export function suggestNextPcNumber(existingNumbers: readonly string[]): string {
  const taken = new Set(existingNumbers.map((n) => normalizePcNumber(n).toLowerCase()).filter(Boolean));
  if (taken.size === 0) return 'PC-01';

  let bestPrefix = 'PC-';
  let bestWidth = 2;
  let maxNum = 0;

  for (const raw of existingNumbers) {
    const clean = normalizePcNumber(raw);
    const match = clean.match(/^(.*?)(\d+)$/);
    if (!match) continue;
    const prefix = match[1] || 'PC-';
    const digits = match[2];
    const parsed = Number.parseInt(digits, 10);
    if (!Number.isFinite(parsed)) continue;
    if (parsed >= maxNum) {
      maxNum = parsed;
      bestPrefix = prefix;
      bestWidth = Math.max(2, digits.length);
    }
  }

  let candidateNum = Math.max(1, maxNum + 1);
  while (candidateNum < maxNum + 5000) {
    const padded = String(candidateNum).padStart(bestWidth, '0');
    const candidate = `${bestPrefix}${padded}`;
    if (!taken.has(candidate.toLowerCase())) {
      return candidate;
    }
    candidateNum += 1;
  }

  return `PC-${taken.size + 1}`;
}

/** Natural alphanumeric sorting (PC-01, PC-02, ..., PC-10) for PC cards. */
export function sortComputersNaturally(rows: readonly LabComputerRow[]): LabComputerRow[] {
  return [...rows].sort((a, b) =>
    a.pc_number.localeCompare(b.pc_number, undefined, { numeric: true, sensitivity: 'base' })
  );
}

/** Computes live lab summary counters strictly from all DB PC records in a lab. */
export function computeLabInventoryStats(rows: readonly LabComputerRow[]): LabInventoryStats {
  let working = 0;
  let notWorking = 0;
  let internetAvailable = 0;
  let internetNotAvailable = 0;

  for (const row of rows) {
    if (row.system_status === 'NOT_WORKING') notWorking += 1;
    else working += 1;

    if (row.internet_status === 'NOT_AVAILABLE') internetNotAvailable += 1;
    else internetAvailable += 1;
  }

  return {
    total: rows.length,
    working,
    notWorking,
    internetAvailable,
    internetNotAvailable,
  };
}

/** Filters PCs by independent status filter and search keyword. */
export function filterLabComputers(
  rows: readonly LabComputerRow[],
  filterKey: ComputerFilterKey,
  searchQuery: string
): LabComputerRow[] {
  const q = searchQuery.trim().toLowerCase();
  return rows.filter((row) => {
    if (filterKey === 'WORKING' && row.system_status !== 'WORKING') return false;
    if (filterKey === 'NOT_WORKING' && row.system_status !== 'NOT_WORKING') return false;
    if (filterKey === 'INTERNET_AVAILABLE' && row.internet_status !== 'AVAILABLE') return false;
    if (filterKey === 'INTERNET_NOT_AVAILABLE' && row.internet_status !== 'NOT_AVAILABLE') return false;

    if (q) {
      const hit =
        row.pc_number.toLowerCase().includes(q) ||
        (row.computer_name ?? '').toLowerCase().includes(q) ||
        (row.asset_id ?? '').toLowerCase().includes(q) ||
        (row.configuration ?? '').toLowerCase().includes(q) ||
        (row.remarks ?? '').toLowerCase().includes(q);
      if (!hit) return false;
    }
    return true;
  });
}

function isDuplicatePcError(err: PostgrestErrorLike | null): boolean {
  if (!err) return false;
  const msg = (err.message ?? '').toLowerCase();
  return (
    err.code === '23505' ||
    msg.includes('uq_lab_computers') ||
    msg.includes('duplicate key value violates unique constraint')
  );
}

function mapMutationError(
  err: PostgrestErrorLike | null,
  fallback: string,
  pcNumber?: string
): { message: string; isDuplicate: boolean; migrationPending: boolean } {
  if (!err) return { message: fallback, isDuplicate: false, migrationPending: false };

  if (isMissingRelationError(err)) {
    return {
      message: `Lab PC Inventory table is not initialized yet. Ask an administrator to run ${LAB_SYSTEMS_MIGRATION_FILE} in Supabase SQL Editor.`,
      isDuplicate: false,
      migrationPending: true,
    };
  }

  if (isDuplicatePcError(err)) {
    return {
      message: pcNumber
        ? `PC number "${pcNumber}" already exists in this laboratory. Choose a unique number.`
        : 'Duplicate PC number in this laboratory. Choose a unique number.',
      isDuplicate: true,
      migrationPending: false,
    };
  }

  const msg = (err.message ?? '').toLowerCase();
  if (err.code === '42501' || msg.includes('row-level security') || msg.includes('permission denied')) {
    return {
      message: 'Access denied: you can only view and manage PCs in your allocated laboratories.',
      isDuplicate: false,
      migrationPending: false,
    };
  }

  return {
    message: sanitizeErrorMessage(err, fallback),
    isDuplicate: false,
    migrationPending: false,
  };
}

/** Fetches per-lab registered PC counts safely across a set of lab IDs. */
export async function fetchLabComputerCountsByLabIds(
  labIds: readonly string[]
): Promise<{ counts: Record<string, number>; migrationPending: boolean; error: string | null }> {
  const uniqueIds = Array.from(new Set(labIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    return { counts: {}, migrationPending: false, error: null };
  }

  const res = await fetchByIdsChunked<{ id: string; lab_id: string }>(uniqueIds, (chunk, from, to) =>
    supabase
      .from('lab_computers')
      .select('id,lab_id')
      .in('lab_id', chunk)
      .order('id')
      .range(from, to)
  );

  if (res.error) {
    if (isMissingRelationError(res.error)) {
      return { counts: {}, migrationPending: true, error: null };
    }
    return {
      counts: {},
      migrationPending: false,
      error: sanitizeErrorMessage(res.error, 'Unable to load lab system counts.'),
    };
  }

  const counts: Record<string, number> = {};
  for (const row of res.data) {
    counts[row.lab_id] = (counts[row.lab_id] ?? 0) + 1;
  }
  return { counts, migrationPending: false, error: null };
}

/** Resolves a readable branch label for a lab row using central branch master data. */
export function resolveLabBranchDisplay(
  lab: { branch_id?: string | null; academic_level?: string | null; department?: string | null },
  branches: BranchRow[]
): { branchLabel: string; resolvedLevel: AcademicLevel | null } {
  const matched = resolveRecordBranch(
    { branch_id: lab.branch_id ?? null, academic_level: lab.academic_level ?? null, branchName: lab.department ?? null },
    branches
  );
  if (matched) {
    return { branchLabel: formatBranchLabel(matched, true), resolvedLevel: matched.academic_level };
  }
  const rawLevel =
    typeof lab.academic_level === 'string' && (lab.academic_level.toUpperCase() === 'DIPLOMA' || lab.academic_level.toUpperCase() === 'DEGREE')
      ? (lab.academic_level.toUpperCase() as AcademicLevel)
      : null;
  const dept = (lab.department ?? '').trim();
  const branchLabel = dept
    ? `${rawLevel ? `${rawLevel === 'DIPLOMA' ? 'Diploma' : 'Degree'} · ` : ''}${dept}`
    : 'Branch Unassigned';
  return { branchLabel, resolvedLevel: rawLevel };
}

/** Fetches ONLY laboratories allocated to the logged-in Lab Assistant alongside registered system totals. */
export async function fetchAllocatedLabsForAssistant(
  userId: string,
  branches: BranchRow[]
): Promise<{ labs: AllocatedLabInfo[]; migrationPending: boolean; error: string | null }> {
  const firstRes = await supabase
    .from('lab_assistant_allocations')
    .select('id,notes,lab:lab_id(id,name,lab_code,location,department,branch_id,academic_level)')
    .eq('lab_assistant_id', userId);

  let allocData: unknown[] | null = firstRes.data;
  let allocError: PostgrestErrorLike | null = firstRes.error;

  if (allocError && isMissingColumnError(allocError)) {
    const fallbackRes = await supabase
      .from('lab_assistant_allocations')
      .select('id,notes,lab:lab_id(id,name,location,department,branch_id,academic_level)')
      .eq('lab_assistant_id', userId);
    allocData = fallbackRes.data;
    allocError = fallbackRes.error;
  }

  if (allocError) {
    return {
      labs: [],
      migrationPending: false,
      error: sanitizeErrorMessage(allocError, 'Failed to load allocated laboratories.'),
    };
  }

  const rawRows = (allocData ?? []) as any[];
  const seenLabIds = new Set<string>();
  const prelimLabs: Omit<AllocatedLabInfo, 'totalSystems'>[] = [];

  for (const row of rawRows) {
    const lab = Array.isArray(row.lab) ? row.lab[0] : row.lab;
    if (!lab?.id || seenLabIds.has(lab.id)) continue;
    seenLabIds.add(lab.id);
    const { branchLabel, resolvedLevel } = resolveLabBranchDisplay(lab, branches);
    prelimLabs.push({
      allocationId: String(row.id),
      id: String(lab.id),
      name: String(lab.name ?? 'Laboratory'),
      lab_code: lab.lab_code ?? null,
      location: lab.location ?? null,
      department: lab.department ?? null,
      branch_id: lab.branch_id ?? null,
      academic_level: resolvedLevel,
      branchLabel,
      notes: row.notes ?? null,
    });
  }

  prelimLabs.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

  const countsRes = await fetchLabComputerCountsByLabIds(prelimLabs.map((l) => l.id));
  const labs: AllocatedLabInfo[] = prelimLabs.map((l) => ({
    ...l,
    totalSystems: countsRes.counts[l.id] ?? 0,
  }));

  return {
    labs,
    migrationPending: countsRes.migrationPending,
    error: countsRes.error,
  };
}

/** Fetches all registered computers for a single laboratory cleanly via pagination. */
export async function fetchLabComputers(
  labId: string
): Promise<{ data: LabComputerRow[]; migrationPending: boolean; error: string | null }> {
  if (!labId) return { data: [], migrationPending: false, error: null };

  const res = await fetchAllPages<LabComputerRow>((from, to) =>
    supabase
      .from('lab_computers')
      .select(LAB_COMPUTER_COLUMNS)
      .eq('lab_id', labId)
      .order('pc_number', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to)
  );

  if (res.error) {
    if (isMissingRelationError(res.error)) {
      return { data: [], migrationPending: true, error: null };
    }
    return {
      data: [],
      migrationPending: false,
      error: sanitizeErrorMessage(res.error, 'Failed to load registered computers for this laboratory.'),
    };
  }

  return {
    data: sortComputersNaturally(res.data),
    migrationPending: false,
    error: null,
  };
}

/** Registers a new computer inside an allocated laboratory (enforces unique (lab_id, pc_number)). */
export async function createLabComputer(input: CreateLabComputerInput): Promise<{
  data: LabComputerRow | null;
  error: string | null;
  isDuplicate: boolean;
  migrationPending: boolean;
}> {
  const pcCheck = validatePcNumberInput(input.pc_number);
  if (!pcCheck.valid) {
    return { data: null, error: pcCheck.error || 'Invalid PC number.', isDuplicate: false, migrationPending: false };
  }

  const payload = {
    lab_id: input.lab_id,
    pc_number: pcCheck.value,
    computer_name: sanitizeText(input.computer_name ?? '', 100) || null,
    asset_id: sanitizeText(input.asset_id ?? '', 80) || null,
    configuration: sanitizeText(input.configuration ?? '', 300) || null,
    system_status: input.system_status ?? 'WORKING',
    internet_status: input.internet_status ?? 'AVAILABLE',
    remarks: sanitizeText(input.remarks ?? '', 500) || null,
  };

  const { data, error } = await supabase
    .from('lab_computers')
    .insert(payload)
    .select(LAB_COMPUTER_COLUMNS)
    .single();

  if (error || !data) {
    const mapped = mapMutationError(error, 'Failed to register computer system.', pcCheck.value);
    return { data: null, error: mapped.message, isDuplicate: mapped.isDuplicate, migrationPending: mapped.migrationPending };
  }

  return { data: data as LabComputerRow, error: null, isDuplicate: false, migrationPending: false };
}

/** Updates system details, System Status, Internet Status, or Remarks independently for one PC. */
export async function updateLabComputer(
  id: string,
  input: UpdateLabComputerInput
): Promise<{
  data: LabComputerRow | null;
  error: string | null;
  isDuplicate: boolean;
  migrationPending: boolean;
}> {
  const payload: Record<string, unknown> = {};
  let nextPcNumber: string | undefined;

  if (input.pc_number !== undefined) {
    const pcCheck = validatePcNumberInput(input.pc_number);
    if (!pcCheck.valid) {
      return { data: null, error: pcCheck.error || 'Invalid PC number.', isDuplicate: false, migrationPending: false };
    }
    nextPcNumber = pcCheck.value;
    payload.pc_number = pcCheck.value;
  }
  if (input.computer_name !== undefined) {
    payload.computer_name = sanitizeText(input.computer_name ?? '', 100) || null;
  }
  if (input.asset_id !== undefined) {
    payload.asset_id = sanitizeText(input.asset_id ?? '', 80) || null;
  }
  if (input.configuration !== undefined) {
    payload.configuration = sanitizeText(input.configuration ?? '', 300) || null;
  }
  if (input.system_status !== undefined) {
    payload.system_status = input.system_status;
  }
  if (input.internet_status !== undefined) {
    payload.internet_status = input.internet_status;
  }
  if (input.remarks !== undefined) {
    payload.remarks = sanitizeText(input.remarks ?? '', 500) || null;
  }

  const { data, error } = await supabase
    .from('lab_computers')
    .update(payload)
    .eq('id', id)
    .select(LAB_COMPUTER_COLUMNS)
    .single();

  if (error || !data) {
    const mapped = mapMutationError(error, 'Failed to update computer system.', nextPcNumber);
    return { data: null, error: mapped.message, isDuplicate: mapped.isDuplicate, migrationPending: mapped.migrationPending };
  }

  return { data: data as LabComputerRow, error: null, isDuplicate: false, migrationPending: false };
}

/** Deletes a computer record inside an allocated laboratory cleanly. */
export async function deleteLabComputer(id: string): Promise<{
  ok: boolean;
  error: string | null;
  migrationPending: boolean;
}> {
  const { error } = await supabase.from('lab_computers').delete().eq('id', id);
  if (error) {
    const mapped = mapMutationError(error, 'Failed to delete computer system.');
    return { ok: false, error: mapped.message, migrationPending: mapped.migrationPending };
  }
  return { ok: true, error: null, migrationPending: false };
}
