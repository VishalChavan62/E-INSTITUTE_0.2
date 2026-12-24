// src/components/faculty/RequestAdjustmentModal.tsx
import React, { useEffect, useRef, useState } from 'react';
import { Calendar, CheckCircle2, Send, UserCheck } from 'lucide-react';
import ModalDialog from '../ui/ModalDialog';
import {
  createFacultyAdjustmentRpc,
  EligibleAdjustmentFaculty,
  getEligibleAdjustmentFacultyRpc,
  getNextDateForWeekdayIst,
  getWeekdayFromIsoDate,
  isLectureDateTimePastIst,
  isSundayIsoDate,
} from '../../lib/adjustmentHelpers';
import { formatSemesterLabel, SemesterRow } from '../../lib/semesterHelpers';
import { LoadingSkeleton } from '../ui/FeedbackStates';

export interface RequestAdjustmentLectureInfo {
  timetableId: string;
  subjectName: string;
  dayOfWeek: string;
  startTime: string;
  endTime: string;
  branch: string;
  semester: string;
  className: string;
  classroomName?: string | null;
}

interface RequestAdjustmentModalProps {
  open: boolean;
  onClose: () => void;
  lecture: RequestAdjustmentLectureInfo | null;
  initialDate?: string | null;
  semesters: SemesterRow[];
  onSuccess: () => void;
}

const RequestAdjustmentModal: React.FC<RequestAdjustmentModalProps> = ({
  open,
  onClose,
  lecture,
  initialDate,
  semesters,
  onSuccess,
}) => {
  const [adjustmentDate, setAdjustmentDate] = useState('');
  const [eligible, setEligible] = useState<EligibleAdjustmentFaculty[]>([]);
  const [loadingEligible, setLoadingEligible] = useState(false);
  const [eligibleError, setEligibleError] = useState<string | null>(null);
  const [replacementId, setReplacementId] = useState('');
  const [reason, setReason] = useState('');
  const [confirmStep, setConfirmStep] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const lockRef = useRef(false);

  useEffect(() => {
    if (!open || !lecture) return;
    const defaultDate =
      initialDate && getWeekdayFromIsoDate(initialDate) === lecture.dayOfWeek
        ? initialDate
        : getNextDateForWeekdayIst(lecture.dayOfWeek);
    setAdjustmentDate(defaultDate);
    setReplacementId('');
    setReason('');
    setConfirmStep(false);
    setSubmitError(null);
    setEligible([]);
    setEligibleError(null);
  }, [open, lecture, initialDate]);

  useEffect(() => {
    if (!open || !lecture || !adjustmentDate) return;
    if (isSundayIsoDate(adjustmentDate)) {
      setEligible([]);
      setReplacementId('');
      setEligibleError('Adjustments cannot be scheduled on Sunday.');
      return;
    }
    const weekday = getWeekdayFromIsoDate(adjustmentDate);
    if (weekday !== lecture.dayOfWeek) {
      setEligible([]);
      setReplacementId('');
      setEligibleError(`Selected date is ${weekday ?? 'invalid'}; choose a ${lecture.dayOfWeek}.`);
      return;
    }
    if (isLectureDateTimePastIst(adjustmentDate, lecture.endTime)) {
      setEligible([]);
      setReplacementId('');
      setEligibleError('Selected lecture date/time has already passed (Asia/Kolkata).');
      return;
    }

    let cancelled = false;
    const fetchEligible = async () => {
      setLoadingEligible(true);
      setEligibleError(null);
      setReplacementId('');
      const res = await getEligibleAdjustmentFacultyRpc(lecture.timetableId, adjustmentDate);
      if (cancelled) return;
      setLoadingEligible(false);
      if (res.error) {
        setEligible([]);
        setEligibleError(res.error);
        return;
      }
      setEligible(res.data);
    };
    fetchEligible();
    return () => {
      cancelled = true;
    };
  }, [open, lecture, adjustmentDate]);

  if (!lecture) return null;

  const availableCount = eligible.filter((f) => f.available).length;
  const pickedFaculty = eligible.find((f) => f.faculty_id === replacementId) ?? null;

  const handleConfirmSend = async () => {
    if (lockRef.current || submitting || !pickedFaculty || !pickedFaculty.available) return;
    lockRef.current = true;
    setSubmitting(true);
    setSubmitError(null);

    try {
      const res = await createFacultyAdjustmentRpc({
        timetableId: lecture.timetableId,
        adjustmentDate,
        replacementFacultyId: pickedFaculty.faculty_id,
        reason,
      });
      if (res.error) {
        setSubmitError(res.error);
        setConfirmStep(false);
        return;
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('e-institute:notifications-updated'));
      }
      onSuccess();
      onClose();
    } finally {
      lockRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      onClose={() => {
        if (!submitting) onClose();
      }}
      title="Request Lecture Adjustment"
      maxWidthClass="max-w-lg"
    >
      <div className="space-y-4">
        <div className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3 text-xs text-[#475569] dark:border-[#3B82F6]/25 dark:bg-[#111B40]/80 dark:text-[#B8C7E8] space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-bold text-sm text-[#0B122C] dark:text-[#F4F7FF]">
              {lecture.subjectName}
            </span>
            <span className="badge-cyan tabular-nums">
              {lecture.dayOfWeek} · {lecture.startTime.slice(0, 5)}–{lecture.endTime.slice(0, 5)}
            </span>
          </div>
          <div>
            {`${lecture.branch} / ${formatSemesterLabel(lecture.semester, semesters, 'short')} / ${lecture.className}${lecture.classroomName ? ` · Room ${lecture.classroomName}` : ''}`}
          </div>
        </div>

        {submitError && <p role="alert" className="alert-error text-xs">{submitError}</p>}

        {confirmStep && pickedFaculty ? (
          <div className="space-y-3 rounded-xl border border-amber-300 bg-amber-50/70 p-3.5 text-xs dark:border-amber-500/35 dark:bg-amber-950/20">
            <div className="flex items-center gap-2 font-bold text-[#0B122C] dark:text-[#F4F7FF]">
              <CheckCircle2 className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              Confirm Adjustment Request
            </div>
            <div className="space-y-1 text-[#475569] dark:text-[#B8C7E8]">
              <div>
                <strong>Date:</strong> {adjustmentDate} ({lecture.dayOfWeek})
              </div>
              <div>
                <strong>Send To:</strong> {pickedFaculty.name}
              </div>
              <div>
                <strong>Reason:</strong> {reason.trim() || '—'}
              </div>
              <div className="text-[11px] text-amber-800 dark:text-amber-300">
                Status starts as PENDING. Responsibility transfers only after {pickedFaculty.name} accepts.
              </div>
            </div>
            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setConfirmStep(false)}
                className="btn-fintech-secondary text-xs"
              >
                Back
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleConfirmSend}
                className="btn-fintech text-xs inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                {submitting ? 'Sending...' : 'Confirm & Send Request'}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div>
              <label htmlFor="f2f-adj-date" className="form-label inline-flex items-center gap-1.5">
                <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                Adjustment Date ({lecture.dayOfWeek}) *
              </label>
              <input
                id="f2f-adj-date"
                type="date"
                required
                value={adjustmentDate}
                onChange={(e) => setAdjustmentDate(e.target.value)}
                className="w-full"
              />
            </div>

            <div>
              <label htmlFor="f2f-adj-faculty" className="form-label inline-flex items-center gap-1.5">
                <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                Eligible Subject Faculty *
              </label>
              {loadingEligible ? (
                <LoadingSkeleton rows={2} />
              ) : eligibleError ? (
                <p role="alert" className="alert-warn text-xs">{eligibleError}</p>
              ) : (
                <>
                  <select
                    id="f2f-adj-faculty"
                    required
                    disabled={availableCount === 0}
                    value={replacementId}
                    onChange={(e) => setReplacementId(e.target.value)}
                    className="w-full disabled:opacity-65"
                  >
                    <option value="">
                      {eligible.length === 0
                        ? 'No same-branch faculty hold an active allocation for this subject'
                        : availableCount === 0
                          ? 'All eligible faculty have conflicting lectures/requests'
                          : 'Select Eligible Faculty'}
                    </option>
                    {eligible.map((f) => (
                      <option key={f.faculty_id} value={f.faculty_id} disabled={!f.available}>
                        {f.name}
                        {f.same_class ? ' [Same Class]' : ''}
                        {f.available ? ' — Available' : ` — ${f.conflict_label ?? 'Unavailable'}`}
                      </option>
                    ))}
                  </select>
                  {eligible.length === 0 && (
                    <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
                      Eligibility requires an active allocation for this subject in the same branch, academic level, and semester.
                    </p>
                  )}
                </>
              )}
            </div>

            <div>
              <label htmlFor="f2f-adj-reason" className="form-label">Reason (Optional)</label>
              <textarea
                id="f2f-adj-reason"
                rows={2}
                maxLength={300}
                placeholder="e.g. Medical leave, exam duty, official work"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="w-full text-sm"
              />
            </div>

            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={submitting}
                onClick={onClose}
                className="btn-fintech-secondary text-xs"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  loadingEligible ||
                  Boolean(eligibleError) ||
                  !pickedFaculty ||
                  !pickedFaculty.available
                }
                onClick={() => setConfirmStep(true)}
                className="btn-fintech text-xs disabled:opacity-50"
              >
                Review Request
              </button>
            </div>
          </div>
        )}
      </div>
    </ModalDialog>
  );
};

export default RequestAdjustmentModal;
