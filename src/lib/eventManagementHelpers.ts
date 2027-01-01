// src/lib/eventManagementHelpers.ts
import { supabase } from './supabaseClient';
import { AcademicLevel } from './adminHelpers';

export const NAAC_TEMPLATE_DISCLAIMER =
  'Institutionally reusable NAAC-oriented questions, not an official NAAC-prescribed questionnaire. Do not claim accreditation compliance based solely on this template.';

export const NAAC_FORMULA_NOTE =
  'Averages exclude blank/NULL answers (never treated as 0). score_pct = ROUND((avg / max_scale) * 100, 2). recommendation_pct = ROUND((Yes / (Yes + No + Maybe)) * 100, 2).';

export const EVENT_CATEGORIES = [
  'Expert Lecture',
  'Guest Lecture',
  'Workshop',
  'Seminar',
  'Webinar',
  'Technical Event',
  'Training Program',
  'Industrial Visit',
  'Other',
] as const;

export type EventCategory = (typeof EVENT_CATEGORIES)[number];

export const EVENT_MODES = ['Offline', 'Online', 'Hybrid'] as const;
export type EventMode = (typeof EVENT_MODES)[number];

export const CANONICAL_EVENT_YEARS = ['FY', 'SY', 'TY', 'Final Year'] as const;

export function normalizeEventYearToken(raw?: string | null): string | null {
  const cleaned = String(raw ?? '').trim();
  if (!cleaned) return null;
  const compact = cleaned.toLowerCase().replace(/[.\s-]+/g, '');
  if (
    ['fy', '1', '1st', '1styr', '1styear', 'first', 'firstyear', 'year1', 'fe', 'fydiploma', 'fydegree'].includes(compact)
  ) {
    return 'FY';
  }
  if (
    ['sy', '2', '2nd', '2ndyr', '2ndyear', 'second', 'secondyear', 'year2', 'se', 'sydiploma', 'sydegree'].includes(compact)
  ) {
    return 'SY';
  }
  if (
    ['ty', '3', '3rd', '3rdyr', '3rdyear', 'third', 'thirdyear', 'year3', 'te', 'tydiploma', 'tydegree'].includes(compact)
  ) {
    return 'TY';
  }
  if (
    ['finalyear', 'final', 'finalyr', 'be', '4', '4th', '4thyr', '4thyear', 'fourth', 'fourthyear', 'year4', 'by'].includes(compact)
  ) {
    return 'Final Year';
  }
  return cleaned.toLowerCase();
}

export function parseTargetYears(raw?: string | null): string[] {
  const cleaned = String(raw ?? '').trim();
  if (!cleaned) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of cleaned.split(',')) {
    const norm = normalizeEventYearToken(part);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }
  return out;
}

export function formatTargetYears(years: readonly string[]): string {
  const canonicalOrder: string[] = [...CANONICAL_EVENT_YEARS];
  const parsed = parseTargetYears(years.join(','));
  parsed.sort((a, b) => {
    const ia = canonicalOrder.indexOf(a);
    const ib = canonicalOrder.indexOf(b);
    if (ia === -1 && ib === -1) return a.localeCompare(b);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
  return parsed.join(',');
}

export function matchesTargetYear(targetYear?: string | null, studentYear?: string | null): boolean {
  const cleanedTarget = String(targetYear ?? '').trim();
  if (!cleanedTarget) return true;
  const studentNorm = normalizeEventYearToken(studentYear);
  if (!studentNorm) return false;
  const tokens = parseTargetYears(cleanedTarget);
  if (tokens.length === 0) return false;
  return tokens.includes(studentNorm);
}

export function isTargetYearAllFirstYear(targetYear?: string | null): boolean {
  const cleanedTarget = String(targetYear ?? '').trim();
  if (!cleanedTarget) return true;
  const tokens = parseTargetYears(cleanedTarget);
  if (tokens.length === 0) return false;
  return tokens.every((t) => t === 'FY');
}

const ROMAN_SEM_MAP: Record<string, number> = {
  i: 1,
  ii: 2,
  iii: 3,
  iv: 4,
  v: 5,
  vi: 6,
  vii: 7,
  viii: 8,
};

export function parseSemesterNumbers(raw?: string | null): number[] {
  const cleaned = String(raw ?? '').trim();
  if (!cleaned) return [];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const part of cleaned.split(',')) {
    const token = part
      .trim()
      .toLowerCase()
      .replace(/^(?:sem(?:ester)?[\s._-]*)/, '')
      .replace(/([\s._-]*sem(?:ester)?)$/, '')
      .trim();
    if (!token) continue;
    let n: number | null = null;
    const m = token.match(/^0*([1-8])(?:st|nd|rd|th)?$/);
    if (m) {
      n = Number.parseInt(m[1], 10);
    } else if (token in ROMAN_SEM_MAP) {
      n = ROMAN_SEM_MAP[token];
    }
    if (n === null || seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  return out;
}

export function normalizeEventClassToken(raw?: string | null): string | null {
  const cleaned = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/^(?:division|div|class|section|sec)[\s._-]+/, '')
    .trim();
  return cleaned || null;
}

export function matchesTargetClass(targetClass?: string | null, studentClass?: string | null): boolean {
  const cleanedTarget = String(targetClass ?? '').trim();
  if (!cleanedTarget) return true;
  const studentNorm = normalizeEventClassToken(studentClass);
  if (!studentNorm) return false;
  const tokens = cleanedTarget
    .split(',')
    .map((p) => normalizeEventClassToken(p))
    .filter((t): t is string => Boolean(t));
  if (tokens.length === 0) return false;
  return tokens.includes(studentNorm);
}

export function matchesTargetSemester(targetSemester?: string | null, studentSemester?: string | null): boolean {
  const cleanedTarget = String(targetSemester ?? '').trim();
  if (!cleanedTarget) return true;
  const stuNums = parseSemesterNumbers(studentSemester);
  if (stuNums.length === 0) return false;
  const targetNums = parseSemesterNumbers(cleanedTarget);
  if (targetNums.length === 0) return false;
  return targetNums.includes(stuNums[0]);
}

/** Converts UTC ISO timestamp into local YYYY-MM-DDTHH:mm for <input type="datetime-local">. */
export function toLocalDateTimeInputValue(iso?: string | null): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

/** Safely converts local <input type="datetime-local"> string to UTC ISO string. */
export function fromLocalDateTimeInputValue(localStr?: string | null): string | null {
  const trimmed = String(localStr ?? '').trim();
  if (!trimmed) return null;
  const dt = new Date(trimmed);
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toISOString();
}

export const EVENT_STATUSES = [
  'Draft',
  'Published',
  'Completed',
  'Cancelled',
  'Archived',
] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

export type AttendanceVerificationMode = 'FEEDBACK_ONLY' | 'HOD_MANUAL' | 'OTP';
export type FeedbackFormStatus = 'Draft' | 'Published' | 'Closed';

export const QUESTION_TYPE_OPTIONS = [
  { value: 'short_answer', label: 'Short Answer' },
  { value: 'long_answer', label: 'Long Answer' },
  { value: 'multiple_choice', label: 'Multiple Choice' },
  { value: 'checkboxes', label: 'Checkboxes' },
  { value: 'dropdown', label: 'Dropdown' },
  { value: 'rating', label: 'Rating (1–5)' },
  { value: 'linear_scale', label: 'Linear Scale' },
] as const;

export type FeedbackQuestionType = (typeof QUESTION_TYPE_OPTIONS)[number]['value'];

export type NaacDimension =
  | 'SPEAKER'
  | 'CONTENT'
  | 'ORGANIZATION'
  | 'OVERALL'
  | 'RECOMMENDATION'
  | 'COMMENT';

export interface FeedbackOptionInput {
  id?: string;
  label: string;
  value?: string;
  score?: number | null;
}

export interface FeedbackQuestionInput {
  id?: string;
  key?: string | null;
  text: string;
  type: FeedbackQuestionType;
  required: boolean;
  scale_min?: number | null;
  scale_max?: number | null;
  scale_min_label?: string | null;
  scale_max_label?: string | null;
  dimension?: NaacDimension | null;
  options?: FeedbackOptionInput[];
}

export interface FeedbackSectionInput {
  id?: string;
  title: string;
  description?: string | null;
  questions: FeedbackQuestionInput[];
}

export interface EventRecord {
  id: string;
  title: string;
  description: string | null;
  activity_date: string;
  event_time: string | null;
  end_time?: string | null;
  venue?: string | null;
  event_mode?: EventMode | null;
  event_category?: EventCategory | null;
  event_status?: EventStatus | null;
  academic_year?: string | null;
  speaker_name: string | null;
  speaker_designation?: string | null;
  speaker_organization?: string | null;
  guest_details?: string | null;
  target_branch: string | null;
  branch_id?: string | null;
  academic_level?: AcademicLevel | null;
  target_year?: string | null;
  target_semester?: string | null;
  target_class: string | null;
  photo_urls?: string[] | null;
  attendance_verification_mode?: AttendanceVerificationMode | null;
  created_by?: string | null;
  created_at?: string | null;
}

export interface FeedbackFormRow {
  id: string;
  activity_id: string;
  title: string;
  description: string | null;
  status: FeedbackFormStatus;
  submission_deadline: string | null;
  allow_resubmission: boolean;
  auto_record_attendance: boolean;
  template_code: string | null;
  template_version: string | null;
  current_version_no: number;
  published_version_id: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface LoadedFormSchema {
  form: FeedbackFormRow | null;
  versionId: string | null;
  versionNo: number | null;
  versionStatus: 'Draft' | 'Published' | 'Archived' | null;
  sections: FeedbackSectionInput[];
}

export interface EventReportSummary {
  activity_id: string;
  title: string;
  activity_date: string;
  event_status: EventStatus;
  total_eligible: number;
  total_feedback: number;
  total_attendance_recorded: number;
  total_attendance_verified: number;
  pending_feedback: number;
  attendance_recorded_pct: number | null;
  attendance_verified_pct: number | null;
  feedback_pct: number | null;
}

export interface EventStudentReportRow {
  student_id: string;
  roll_no: string;
  name: string;
  branch: string;
  branch_id: string;
  academic_level: AcademicLevel;
  year: string;
  semester: string;
  class_name: string;
  feedback_status: 'SUBMITTED' | 'SUBMITTED_LEGACY' | 'PENDING';
  feedback_submitted_at: string | null;
  response_id: string | null;
  attendance_sync_status: 'PENDING' | 'RECORDED' | 'FAILED' | 'SKIPPED' | null;
  attendance_status: 'VERIFIED' | 'RECORDED_UNVERIFIED' | 'NOT_RECORDED';
  verification_method: string | null;
  attendance_recorded_at: string | null;
  attendance_verified_at: string | null;
}

export interface EventQuestionStat {
  question_id: string;
  section_title: string;
  question_text: string;
  question_type: FeedbackQuestionType;
  naac_dimension: NaacDimension | null;
  valid_count: number;
  blank_count: number;
  avg_rating: number | null;
  score_pct: number | null;
}

export interface EventDimensionStat {
  avg_rating: number;
  valid_count: number;
  score_pct: number;
}

export interface EventNaacAnalytics {
  activity_id: string;
  total_responses: number;
  disclaimer: string;
  formula_note: string;
  dimensions: Partial<Record<'SPEAKER' | 'CONTENT' | 'ORGANIZATION' | 'OVERALL', EventDimensionStat>>;
  recommendation: {
    yes_count: number;
    valid_count: number;
    recommendation_pct: number | null;
  };
  questions: EventQuestionStat[];
  comments: { question_text: string; comment: string; submitted_at: string }[];
}

export interface ConsolidatedEventNaacRow {
  activity_id: string;
  title: string;
  event_category: string;
  academic_year: string | null;
  activity_date: string;
  speaker_name: string | null;
  target_branch: string | null;
  event_status: string;
  summary: EventReportSummary;
  analytics: EventNaacAnalytics;
}

export interface ConsolidatedEventNaacReport {
  generated_at: string;
  disclaimer: string;
  events: ConsolidatedEventNaacRow[];
}

export interface FeedbackAnswerPayload {
  text?: string;
  option_id?: string;
  option_ids?: string[];
  numeric?: number;
}

export interface SubmitFeedbackResult {
  ok: boolean;
  feedback_submitted: boolean;
  response_id: string;
  attendance_sync_status: 'PENDING' | 'RECORDED' | 'FAILED' | 'SKIPPED';
  attendance_recorded: boolean;
  attendance_verified: boolean;
  can_retry_attendance: boolean;
  otp_result: { ok: boolean; code?: string; message?: string; verified?: boolean } | null;
}

export interface VerifyOtpResult {
  ok: boolean;
  verified?: boolean;
  code?: string;
  message?: string;
  verification_status?: string;
  verification_method?: string;
}

export const DEFAULT_LIKERT_OPTIONS = (): FeedbackOptionInput[] => [
  { label: 'Strongly Agree', value: 'Strongly Agree', score: 5 },
  { label: 'Agree', value: 'Agree', score: 4 },
  { label: 'Neutral', value: 'Neutral', score: 3 },
  { label: 'Disagree', value: 'Disagree', score: 2 },
  { label: 'Strongly Disagree', value: 'Strongly Disagree', score: 1 },
];

export const DEFAULT_RATING_OPTIONS = (): FeedbackOptionInput[] => [
  { label: 'Excellent', value: 'Excellent', score: 5 },
  { label: 'Very Good', value: 'Very Good', score: 4 },
  { label: 'Good', value: 'Good', score: 3 },
  { label: 'Fair', value: 'Fair', score: 2 },
  { label: 'Poor', value: 'Poor', score: 1 },
];

export const DEFAULT_RECOMMENDATION_OPTIONS = (): FeedbackOptionInput[] => [
  { label: 'Yes', value: 'Yes', score: null },
  { label: 'No', value: 'No', score: null },
  { label: 'Maybe', value: 'Maybe', score: null },
];

/**
 * Exact client-side mirror of immutable DB seed `NAAC_STANDARD` v1.0 (4 sections, 18 questions).
 * Always cloned into event-specific drafts; editing an event form never modifies this factory.
 */
export function buildStandardNaacTemplateSections(): FeedbackSectionInput[] {
  const likertQ = (key: string, text: string, dimension: NaacDimension): FeedbackQuestionInput => ({
    key,
    text,
    type: 'multiple_choice',
    required: true,
    dimension,
    options: DEFAULT_LIKERT_OPTIONS(),
  });

  return [
    {
      title: 'SECTION A: RESOURCE PERSON / SPEAKER EVALUATION',
      description: 'Rate each statement from 5 (Strongly Agree) to 1 (Strongly Disagree).',
      questions: [
        likertQ('A1', 'The speaker demonstrated good knowledge of the subject.', 'SPEAKER'),
        likertQ('A2', 'The speaker explained the topic clearly and effectively.', 'SPEAKER'),
        likertQ('A3', 'The speaker presented the content in a well-organized manner.', 'SPEAKER'),
        likertQ('A4', 'The speaker encouraged student participation and interaction.', 'SPEAKER'),
        likertQ('A5', 'The speaker addressed the questions raised by participants.', 'SPEAKER'),
      ],
    },
    {
      title: 'SECTION B: CONTENT AND LEARNING OUTCOMES',
      description: 'Rate each statement from 5 (Strongly Agree) to 1 (Strongly Disagree).',
      questions: [
        likertQ('B6', 'The content of the session was relevant to your academic curriculum.', 'CONTENT'),
        likertQ('B7', 'The session enhanced your subject knowledge and understanding.', 'CONTENT'),
        likertQ('B8', 'The information provided was useful for your academic and professional development.', 'CONTENT'),
        likertQ('B9', 'The session provided practical knowledge and real-world applications.', 'CONTENT'),
        likertQ('B10', 'The objectives of the session were achieved.', 'CONTENT'),
      ],
    },
    {
      title: 'SECTION C: EVENT ORGANIZATION',
      description: 'Rate each statement from 5 (Strongly Agree) to 1 (Strongly Disagree).',
      questions: [
        likertQ('C11', 'The event was well organized and properly coordinated.', 'ORGANIZATION'),
        likertQ('C12', 'The duration of the session was appropriate.', 'ORGANIZATION'),
        likertQ('C13', 'The venue / online platform and technical arrangements were satisfactory.', 'ORGANIZATION'),
        likertQ('C14', 'The information and instructions provided before the event were clear.', 'ORGANIZATION'),
      ],
    },
    {
      title: 'SECTION D: OVERALL FEEDBACK',
      description: 'Provide your overall rating and suggestions.',
      questions: [
        {
          key: 'D15',
          text: 'Overall, how would you rate this event?',
          type: 'rating',
          required: true,
          dimension: 'OVERALL',
          scale_min: 1,
          scale_max: 5,
          scale_min_label: 'Poor',
          scale_max_label: 'Excellent',
          options: DEFAULT_RATING_OPTIONS(),
        },
        {
          key: 'D16',
          text: 'Would you recommend similar sessions in the future?',
          type: 'multiple_choice',
          required: true,
          dimension: 'RECOMMENDATION',
          options: DEFAULT_RECOMMENDATION_OPTIONS(),
        },
        {
          key: 'D17',
          text: 'What was the most useful aspect of this session?',
          type: 'long_answer',
          required: false,
          dimension: 'COMMENT',
        },
        {
          key: 'D18',
          text: 'What improvements would you suggest for future events?',
          type: 'long_answer',
          required: false,
          dimension: 'COMMENT',
        },
      ],
    },
  ];
}

export function getEventFeedbackDisplayState(
  ev: Pick<EventRecord, 'activity_date' | 'event_time' | 'end_time' | 'event_status'>,
  form: Pick<FeedbackFormRow, 'status' | 'submission_deadline' | 'allow_resubmission'> | null,
  hasSubmitted: boolean
): 'Feedback Submitted' | 'Feedback Available' | 'Feedback Closed' | 'Completed' | 'Ongoing' | 'Upcoming' {
  if (hasSubmitted && !(form?.allow_resubmission && form.status === 'Published')) {
    return 'Feedback Submitted';
  }
  if (form) {
    const deadlinePassed = Boolean(
      form.submission_deadline && new Date(form.submission_deadline).getTime() < Date.now()
    );
    if (form.status === 'Published' && !deadlinePassed) {
      return 'Feedback Available';
    }
    if (form.status === 'Closed' || deadlinePassed) {
      return 'Feedback Closed';
    }
  }
  if (ev.event_status === 'Completed') return 'Completed';
  const today = new Date();
  const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  if (ev.activity_date > todayIso) return 'Upcoming';
  if (ev.activity_date < todayIso) return 'Completed';
  return 'Ongoing';
}

/** Pure numeric average excluding null/blank/NaN (never converts blank to 0). */
export function computeValidNumericAverage(
  values: (number | null | undefined)[],
  maxScale = 5
): { validCount: number; blankCount: number; avg: number | null; pct: number | null } {
  let sum = 0;
  let validCount = 0;
  let blankCount = 0;
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      sum += v;
      validCount += 1;
    } else {
      blankCount += 1;
    }
  }
  if (validCount === 0) {
    return { validCount: 0, blankCount, avg: null, pct: null };
  }
  const avg = Math.round((sum / validCount) * 100) / 100;
  const pct = maxScale > 0 ? Math.round((avg / maxScale) * 10000) / 100 : null;
  return { validCount, blankCount, avg, pct };
}

export async function fetchEventFormSchema(
  activityId: string,
  mode: 'hod' | 'student'
): Promise<{ data: LoadedFormSchema; error: any }> {
  const formRes = await supabase
    .from('event_feedback_forms')
    .select('id,activity_id,title,description,status,submission_deadline,allow_resubmission,auto_record_attendance,template_code,template_version,current_version_no,published_version_id,created_at,updated_at')
    .eq('activity_id', activityId)
    .maybeSingle();

  if (formRes.error) {
    return {
      data: { form: null, versionId: null, versionNo: null, versionStatus: null, sections: [] },
      error: formRes.error,
    };
  }
  if (!formRes.data) {
    return {
      data: { form: null, versionId: null, versionNo: null, versionStatus: null, sections: [] },
      error: null,
    };
  }

  const form = formRes.data as FeedbackFormRow;
  let versionRow: { id: string; version_no: number; status: 'Draft' | 'Published' | 'Archived' } | null = null;

  if (mode === 'student') {
    if (!form.published_version_id) {
      return {
        data: { form, versionId: null, versionNo: null, versionStatus: null, sections: [] },
        error: null,
      };
    }
    const vRes = await supabase
      .from('event_feedback_form_versions')
      .select('id,version_no,status')
      .eq('id', form.published_version_id)
      .maybeSingle();
    if (vRes.error) {
      return { data: { form, versionId: null, versionNo: null, versionStatus: null, sections: [] }, error: vRes.error };
    }
    versionRow = vRes.data as any;
  } else {
    const vRes = await supabase
      .from('event_feedback_form_versions')
      .select('id,version_no,status')
      .eq('form_id', form.id)
      .order('version_no', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (vRes.error) {
      return { data: { form, versionId: null, versionNo: null, versionStatus: null, sections: [] }, error: vRes.error };
    }
    versionRow = vRes.data as any;
  }

  if (!versionRow) {
    return {
      data: { form, versionId: null, versionNo: null, versionStatus: null, sections: [] },
      error: null,
    };
  }

  const secRes = await supabase
    .from('event_feedback_sections')
    .select('id,title,description,sort_order')
    .eq('version_id', versionRow.id)
    .order('sort_order', { ascending: true });
  if (secRes.error) {
    return {
      data: { form, versionId: versionRow.id, versionNo: versionRow.version_no, versionStatus: versionRow.status, sections: [] },
      error: secRes.error,
    };
  }

  const sectionIds = (secRes.data ?? []).map((s: any) => s.id);
  const qRes = sectionIds.length > 0
    ? await supabase
        .from('event_feedback_questions')
        .select('id,section_id,question_text,question_type,is_required,sort_order,scale_min,scale_max,scale_min_label,scale_max_label,naac_dimension,source_question_key')
        .in('section_id', sectionIds)
        .order('sort_order', { ascending: true })
    : { data: [], error: null };
  if (qRes.error) {
    return {
      data: { form, versionId: versionRow.id, versionNo: versionRow.version_no, versionStatus: versionRow.status, sections: [] },
      error: qRes.error,
    };
  }

  const questionIds = (qRes.data ?? []).map((q: any) => q.id);
  const oRes = questionIds.length > 0
    ? await supabase
        .from('event_feedback_question_options')
        .select('id,question_id,option_label,option_value,numeric_score,sort_order')
        .in('question_id', questionIds)
        .order('sort_order', { ascending: true })
    : { data: [], error: null };
  if (oRes.error) {
    return {
      data: { form, versionId: versionRow.id, versionNo: versionRow.version_no, versionStatus: versionRow.status, sections: [] },
      error: oRes.error,
    };
  }

  const optsByQ = new Map<string, FeedbackOptionInput[]>();
  (oRes.data ?? []).forEach((o: any) => {
    const arr = optsByQ.get(o.question_id) ?? [];
    arr.push({
      id: o.id,
      label: o.option_label,
      value: o.option_value,
      score: o.numeric_score !== null && o.numeric_score !== undefined ? Number(o.numeric_score) : null,
    });
    optsByQ.set(o.question_id, arr);
  });

  const qsBySec = new Map<string, FeedbackQuestionInput[]>();
  (qRes.data ?? []).forEach((q: any) => {
    const arr = qsBySec.get(q.section_id) ?? [];
    arr.push({
      id: q.id,
      key: q.source_question_key,
      text: q.question_text,
      type: q.question_type,
      required: Boolean(q.is_required),
      scale_min: q.scale_min,
      scale_max: q.scale_max,
      scale_min_label: q.scale_min_label,
      scale_max_label: q.scale_max_label,
      dimension: q.naac_dimension,
      options: optsByQ.get(q.id) ?? [],
    });
    qsBySec.set(q.section_id, arr);
  });

  const sections: FeedbackSectionInput[] = (secRes.data ?? []).map((s: any) => ({
    id: s.id,
    title: s.title,
    description: s.description,
    questions: qsBySec.get(s.id) ?? [],
  }));

  return {
    data: {
      form,
      versionId: versionRow.id,
      versionNo: versionRow.version_no,
      versionStatus: versionRow.status,
      sections,
    },
    error: null,
  };
}

export async function cloneNaacFeedbackTemplateRpc(formId: string) {
  return await supabase.rpc('clone_naac_feedback_template', { p_form_id: formId });
}

export async function saveEventFeedbackFormDraftRpc(params: {
  activityId: string;
  title: string;
  description?: string | null;
  deadline?: string | null;
  allowResubmission: boolean;
  autoRecordAttendance: boolean;
  sections: FeedbackSectionInput[];
}) {
  return await supabase.rpc('save_event_feedback_form_draft', {
    p_activity_id: params.activityId,
    p_title: params.title,
    p_description: params.description || null,
    p_deadline: params.deadline || null,
    p_allow_resubmission: params.allowResubmission,
    p_auto_record_attendance: params.autoRecordAttendance,
    p_sections: params.sections,
  });
}

export async function publishEventFeedbackFormRpc(formId: string) {
  return await supabase.rpc('publish_event_feedback_form', { p_form_id: formId });
}

export async function closeEventFeedbackFormRpc(formId: string) {
  return await supabase.rpc('close_event_feedback_form', { p_form_id: formId });
}

export async function setEventStatusRpc(activityId: string, status: EventStatus) {
  return await supabase.rpc('set_event_status', { p_activity_id: activityId, p_status: status });
}

export async function hodDeleteEventRpc(activityId: string) {
  return await supabase.rpc('hod_delete_event', { p_activity_id: activityId });
}

export async function setEventVerificationOtpRpc(
  activityId: string,
  otp: string,
  expiresAtIso: string,
  maxAttempts = 5
) {
  return await supabase.rpc('set_event_verification_otp', {
    p_activity_id: activityId,
    p_otp: otp,
    p_expires_at: expiresAtIso,
    p_max_attempts: maxAttempts,
  });
}

export async function verifyEventAttendanceOtpRpc(
  activityId: string,
  otp: string,
  feedbackResponseId?: string | null
) {
  return (await supabase.rpc('verify_event_attendance_otp', {
    p_activity_id: activityId,
    p_otp: otp,
    p_feedback_response_id: feedbackResponseId ?? null,
  })) as { data: VerifyOtpResult | null; error: any };
}

export async function submitEventFeedbackAndAttendanceRpc(
  activityId: string,
  answers: Record<string, FeedbackAnswerPayload>,
  otp?: string | null
) {
  return (await supabase.rpc('submit_event_feedback_and_attendance', {
    p_activity_id: activityId,
    p_answers: answers,
    p_otp: otp?.trim() || null,
  })) as { data: SubmitFeedbackResult | null; error: any };
}

export async function retryEventAttendanceSyncRpc(responseId: string) {
  return await supabase.rpc('retry_event_attendance_sync', { p_response_id: responseId });
}

export async function hodVerifyEventAttendanceRpc(activityId: string, studentIds: string[]) {
  return await supabase.rpc('hod_verify_event_attendance', {
    p_activity_id: activityId,
    p_student_ids: studentIds,
  });
}

export async function getEventReportSummaryRpc(activityId: string) {
  return (await supabase.rpc('get_event_report_summary', { p_activity_id: activityId })) as {
    data: EventReportSummary | null;
    error: any;
  };
}

export async function getEventStudentReportRpc(params: {
  activityId: string;
  branchId?: string | null;
  year?: string | null;
  semester?: string | null;
  className?: string | null;
  feedbackStatus?: string | null;
  attendanceStatus?: string | null;
  limit?: number;
  offset?: number;
}) {
  return (await supabase.rpc('get_event_student_report', {
    p_activity_id: params.activityId,
    p_branch_id: params.branchId || null,
    p_year: params.year || null,
    p_semester: params.semester || null,
    p_class_name: params.className || null,
    p_feedback_status: params.feedbackStatus || null,
    p_attendance_status: params.attendanceStatus || null,
    p_limit: params.limit ?? 50,
    p_offset: params.offset ?? 0,
  })) as {
    data: { total_count: number; limit: number; offset: number; rows: EventStudentReportRow[] } | null;
    error: any;
  };
}

export async function getEventNaacAnalyticsRpc(activityId: string) {
  return (await supabase.rpc('get_event_naac_analytics', { p_activity_id: activityId })) as {
    data: EventNaacAnalytics | null;
    error: any;
  };
}

export async function getConsolidatedEventNaacReportRpc(params: {
  branchId?: string | null;
  academicYear?: string | null;
  fromDate?: string | null;
  toDate?: string | null;
  category?: string | null;
}) {
  return (await supabase.rpc('get_consolidated_event_naac_report', {
    p_branch_id: params.branchId || null,
    p_academic_year: params.academicYear || null,
    p_from_date: params.fromDate || null,
    p_to_date: params.toDate || null,
    p_category: params.category || null,
  })) as {
    data: ConsolidatedEventNaacReport | null;
    error: any;
  };
}

export async function fetchIndividualFeedbackResponse(responseId: string) {
  const { data: resp, error: respErr } = await supabase
    .from('event_feedback_responses')
    .select('id,activity_id,version_id,student_id,submission_seq,attendance_sync_status,submitted_at')
    .eq('id', responseId)
    .maybeSingle();
  if (respErr || !resp) return { data: null, error: respErr };

  const { data: answers, error: ansErr } = await supabase
    .from('event_feedback_answers')
    .select('id,question_id,answer_text,answer_numeric,selected_option_ids')
    .eq('response_id', responseId);
  if (ansErr) return { data: null, error: ansErr };

  const qIds = (answers ?? []).map((a: any) => a.question_id);
  const { data: qs } = qIds.length > 0
    ? await supabase
        .from('event_feedback_questions')
        .select('id,question_text,question_type,sort_order,section_id')
        .in('id', qIds)
    : { data: [] };

  const qMap = new Map<string, any>((qs ?? []).map((q: any) => [q.id, q]));
  const items = (answers ?? []).map((a: any) => ({
    question_id: a.question_id,
    question_text: qMap.get(a.question_id)?.question_text ?? 'Question',
    question_type: qMap.get(a.question_id)?.question_type ?? 'short_answer',
    answer_text: a.answer_text,
    answer_numeric: a.answer_numeric,
  }));

  return { data: { ...resp, items }, error: null };
}
