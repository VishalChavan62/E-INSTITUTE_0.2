// src/components/student/DynamicFeedbackFormModal.tsx
import React, { useEffect, useState } from 'react';
import { CheckCircle2, KeyRound, RefreshCw } from 'lucide-react';
import {
  EventRecord,
  FeedbackAnswerPayload,
  FeedbackQuestionInput,
  fetchEventFormSchema,
  LoadedFormSchema,
  NAAC_TEMPLATE_DISCLAIMER,
  retryEventAttendanceSyncRpc,
  submitEventFeedbackAndAttendanceRpc,
  SubmitFeedbackResult,
} from '../../lib/eventManagementHelpers';
import { sanitizeErrorMessage } from '../../lib/security';
import ModalDialog from '../ui/ModalDialog';
import { LoadingSkeleton } from '../ui/FeedbackStates';

interface DynamicFeedbackFormModalProps {
  event: EventRecord;
  open: boolean;
  onClose: () => void;
  onSubmitted: () => void;
}

const DynamicFeedbackFormModal: React.FC<DynamicFeedbackFormModalProps> = ({
  event,
  open,
  onClose,
  onSubmitted,
}) => {
  const [loading, setLoading] = useState(true);
  const [schema, setSchema] = useState<LoadedFormSchema | null>(null);
  const [answers, setAnswers] = useState<Record<string, FeedbackAnswerPayload>>({});
  const [otp, setOtp] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [result, setResult] = useState<SubmitFeedbackResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setError(null);
    setResult(null);
    setAnswers({});
    setOtp('');
    fetchEventFormSchema(event.id, 'student').then(({ data, error: loadErr }) => {
      if (!active) return;
      if (loadErr) {
        setError(sanitizeErrorMessage(loadErr, 'Failed to load feedback form.'));
      } else {
        setSchema(data);
      }
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [open, event.id]);

  const setAnswer = (qId: string, val: FeedbackAnswerPayload) => {
    setAnswers((prev) => ({ ...prev, [qId]: val }));
  };

  const toggleCheckbox = (qId: string, optId: string) => {
    setAnswers((prev) => {
      const current = prev[qId]?.option_ids ?? [];
      const next = current.includes(optId)
        ? current.filter((x) => x !== optId)
        : [...current, optId];
      return { ...prev, [qId]: { option_ids: next } };
    });
  };

  const validateRequired = (): string | null => {
    if (!schema) return 'Form not loaded.';
    for (const sec of schema.sections) {
      for (const q of sec.questions) {
        if (!q.required || !q.id) continue;
        const a = answers[q.id];
        const hasText = Boolean(a?.text && a.text.trim().length > 0);
        const hasOpt = Boolean(a?.option_id);
        const hasOpts = Boolean(a?.option_ids && a.option_ids.length > 0);
        const hasNum = typeof a?.numeric === 'number' && Number.isFinite(a.numeric);
        if (!hasText && !hasOpt && !hasOpts && !hasNum) {
          return `Please answer required question: "${q.text}"`;
        }
      }
    }
    return null;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    const errMsg = validateRequired();
    if (errMsg) {
      setError(errMsg);
      return;
    }
    setSubmitting(true);
    const { data, error: subErr } = await submitEventFeedbackAndAttendanceRpc(
      event.id,
      answers,
      event.attendance_verification_mode === 'OTP' ? otp : null
    );
    setSubmitting(false);
    if (subErr || !data) {
      setError(sanitizeErrorMessage(subErr, 'Failed to submit feedback.'));
      return;
    }
    setResult(data);
    onSubmitted();
  };

  const handleRetryAttendance = async () => {
    if (!result?.response_id || retrying) return;
    setRetrying(true);
    setError(null);
    const { error: rErr } = await retryEventAttendanceSyncRpc(result.response_id);
    setRetrying(false);
    if (rErr) {
      setError(sanitizeErrorMessage(rErr, 'Attendance sync retry failed.'));
      return;
    }
    setResult((prev) =>
      prev
        ? { ...prev, attendance_sync_status: 'RECORDED', attendance_recorded: true, can_retry_attendance: false }
        : prev
    );
    onSubmitted();
  };

  const renderControl = (q: FeedbackQuestionInput) => {
    const qId = q.id ?? '';
    const val = answers[qId] ?? {};

    if (q.type === 'short_answer') {
      return (
        <input
          type="text"
          maxLength={500}
          required={q.required}
          value={val.text ?? ''}
          onChange={(e) => setAnswer(qId, { text: e.target.value })}
          placeholder="Your answer"
          className="w-full"
        />
      );
    }

    if (q.type === 'long_answer') {
      return (
        <textarea
          rows={3}
          maxLength={4000}
          required={q.required}
          value={val.text ?? ''}
          onChange={(e) => setAnswer(qId, { text: e.target.value })}
          placeholder="Write your response..."
          className="w-full"
        />
      );
    }

    if (q.type === 'dropdown') {
      return (
        <select
          required={q.required}
          value={val.option_id ?? ''}
          onChange={(e) => setAnswer(qId, { option_id: e.target.value || undefined })}
          className="w-full"
        >
          <option value="">Select an option</option>
          {(q.options ?? []).map((o) => (
            <option key={o.id} value={o.id}>{o.label}</option>
          ))}
        </select>
      );
    }

    if (q.type === 'multiple_choice') {
      return (
        <div className="space-y-1.5">
          {(q.options ?? []).map((o) => (
            <label key={o.id} className="flex items-center gap-2 text-sm text-[#475569] dark:text-[#B8C7E8] cursor-pointer">
              <input
                type="radio"
                name={`q-${qId}`}
                value={o.id}
                checked={val.option_id === o.id}
                onChange={() => setAnswer(qId, { option_id: o.id })}
              />
              <span>{o.label}</span>
            </label>
          ))}
        </div>
      );
    }

    if (q.type === 'checkboxes') {
      return (
        <div className="space-y-1.5">
          {(q.options ?? []).map((o) => (
            <label key={o.id} className="flex items-center gap-2 text-sm text-[#475569] dark:text-[#B8C7E8] cursor-pointer">
              <input
                type="checkbox"
                checked={(val.option_ids ?? []).includes(o.id ?? '')}
                onChange={() => o.id && toggleCheckbox(qId, o.id)}
              />
              <span>{o.label}</span>
            </label>
          ))}
        </div>
      );
    }

    const min = q.scale_min ?? 1;
    const max = q.scale_max ?? 5;
    const nums = Array.from({ length: Math.max(1, max - min + 1) }, (_, idx) => min + idx);
    return (
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          {q.scale_min_label && <span className="text-xs text-[#64748B] dark:text-[#8294BC]">{q.scale_min_label}</span>}
          {nums.map((n) => {
            const matchedOpt = (q.options ?? []).find((o) => o.score === n);
            const selected = val.numeric === n;
            return (
              <button
                key={n}
                type="button"
                title={matchedOpt?.label || String(n)}
                onClick={() => setAnswer(qId, { numeric: n })}
                className={`min-h-[40px] min-w-[40px] rounded-lg border px-3 py-1 text-sm font-semibold transition ${
                  selected
                    ? 'border-[#2563EB] bg-[#2563EB] text-white dark:border-[#00E5FF] dark:bg-[#00E5FF] dark:text-[#040715]'
                    : 'border-[#CBD5E1] bg-white text-[#0B122C] hover:bg-[#EFF6FF] dark:border-[#3B82F6]/30 dark:bg-[#111B40] dark:text-[#F4F7FF]'
                }`}
              >
                {n}
              </button>
            );
          })}
          {q.scale_max_label && <span className="text-xs text-[#64748B] dark:text-[#8294BC]">{q.scale_max_label}</span>}
        </div>
        {q.type === 'rating' && val.numeric !== undefined && (
          <div className="text-xs text-[#2563EB] dark:text-[#00E5FF]">
            Selected: {val.numeric} — {(q.options ?? []).find((o) => o.score === val.numeric)?.label || ''}
          </div>
        )}
      </div>
    );
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={schema?.form?.title || `Feedback — ${event.title}`}
      subtitle={`${event.title} · ${event.activity_date}`}
      maxWidthClass="max-w-3xl"
      preventClose={submitting}
    >
      {error && <p role="alert" className="alert-error">{error}</p>}

      {result ? (
        <div className="space-y-4 text-center py-4">
          <CheckCircle2 className="mx-auto h-12 w-12 text-emerald-500" aria-hidden="true" />
          <h2 className="text-lg font-bold text-[#0B122C] dark:text-[#F4F7FF]">
            Thank You — Feedback Submitted
          </h2>
          <div className="flex flex-wrap justify-center gap-2 text-xs">
            <span className="badge-green">Feedback Submitted</span>
            {result.attendance_verified ? (
              <span className="badge-green">Attendance Verified</span>
            ) : result.attendance_recorded ? (
              <span className="badge-amethyst">Attendance Recorded (Pending Verification)</span>
            ) : result.attendance_sync_status === 'FAILED' ? (
              <span className="badge-amber">Attendance Sync Failed</span>
            ) : (
              <span className="badge-amber">Attendance Not Auto-Recorded</span>
            )}
          </div>

          {result.otp_result && !result.otp_result.ok && (
            <p className="alert-error text-left text-xs">
              OTP verification did not succeed: {result.otp_result.message || result.otp_result.code}. Your feedback was saved safely, but physical attendance is NOT marked verified.
            </p>
          )}

          {result.can_retry_attendance && (
            <button type="button" disabled={retrying} onClick={() => void handleRetryAttendance()} className="btn-fintech-secondary text-xs">
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {retrying ? 'Retrying...' : 'Retry Attendance Recording'}
            </button>
          )}

          <div className="pt-2">
            <button type="button" onClick={onClose} className="btn-fintech text-sm">Done</button>
          </div>
        </div>
      ) : loading ? (
        <LoadingSkeleton rows={5} />
      ) : !schema?.form || schema.sections.length === 0 ? (
        <p className="text-sm text-[#475569] dark:text-[#B8C7E8]">No published feedback form is available for this event.</p>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-5">
          {schema.form.description && (
            <p className="text-sm text-[#475569] dark:text-[#B8C7E8]">{schema.form.description}</p>
          )}

          {schema.sections.map((sec, sIdx) => (
            <div key={sec.id ?? sIdx} className="rounded-xl border border-[#CBD5E1] p-4 space-y-4 dark:border-[#3B82F6]/25">
              <div>
                <h3 className="font-bold text-sm text-[#0B122C] dark:text-[#F4F7FF]">{sec.title}</h3>
                {sec.description && <p className="text-xs text-[#64748B] dark:text-[#8294BC] mt-0.5">{sec.description}</p>}
              </div>
              {sec.questions.map((q, qIdx) => (
                <div key={q.id ?? qIdx} className="space-y-1.5">
                  <label className="block text-sm font-medium text-[#0B122C] dark:text-[#F4F7FF]">
                    {qIdx + 1}. {q.text} {q.required && <span className="text-rose-500">*</span>}
                  </label>
                  {renderControl(q)}
                </div>
              ))}
            </div>
          ))}

          {event.attendance_verification_mode === 'OTP' && (
            <div className="rounded-xl border border-[#2563EB]/30 bg-[#EFF6FF]/60 p-4 space-y-2 dark:border-[#00E5FF]/30 dark:bg-[#111B40]/60">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#1D4ED8] dark:text-[#00E5FF]">
                <KeyRound className="h-4 w-4" aria-hidden="true" /> Event Attendance OTP (Optional)
              </div>
              <p className="text-xs text-[#475569] dark:text-[#B8C7E8]">
                Enter the code shared by the event coordinator to verify physical attendance. Leaving this blank submits feedback without marking physical verification.
              </p>
              <input
                type="text"
                maxLength={12}
                placeholder="Enter event OTP"
                value={otp}
                onChange={(e) => setOtp(e.target.value)}
                className="w-full sm:w-56"
              />
            </div>
          )}

          <p className="text-[11px] italic text-[#64748B] dark:text-[#8294BC]">{NAAC_TEMPLATE_DISCLAIMER}</p>

          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" onClick={onClose} disabled={submitting} className="btn-fintech-secondary text-sm">
              Cancel
            </button>
            <button type="submit" disabled={submitting} className="btn-fintech text-sm disabled:opacity-50">
              {submitting ? 'Submitting...' : 'Submit Feedback'}
            </button>
          </div>
        </form>
      )}
    </ModalDialog>
  );
};

export default DynamicFeedbackFormModal;
