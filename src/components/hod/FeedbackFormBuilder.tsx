// src/components/hod/FeedbackFormBuilder.tsx
import React, { useCallback, useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Eye, Plus, Sparkles, Trash2 } from 'lucide-react';
import {
  buildStandardNaacTemplateSections,
  closeEventFeedbackFormRpc,
  EventRecord,
  FeedbackFormRow,
  FeedbackOptionInput,
  FeedbackQuestionInput,
  FeedbackQuestionType,
  FeedbackSectionInput,
  fetchEventFormSchema,
  fromLocalDateTimeInputValue,
  NAAC_TEMPLATE_DISCLAIMER,
  NaacDimension,
  publishEventFeedbackFormRpc,
  QUESTION_TYPE_OPTIONS,
  saveEventFeedbackFormDraftRpc,
  setEventStatusRpc,
  toLocalDateTimeInputValue,
} from '../../lib/eventManagementHelpers';
import { useFeedback } from '../../context/FeedbackContext';
import { sanitizeErrorMessage } from '../../lib/security';
import ModalDialog from '../ui/ModalDialog';
import { LoadingSkeleton } from '../ui/FeedbackStates';

interface FeedbackFormBuilderProps {
  event: EventRecord;
  onClose: () => void;
  onChanged: () => void;
}

const OPTION_TYPES = new Set<FeedbackQuestionType>(['multiple_choice', 'checkboxes', 'dropdown']);
const SCALE_TYPES = new Set<FeedbackQuestionType>(['rating', 'linear_scale']);

const makeEmptyQuestion = (): FeedbackQuestionInput => ({
  text: '',
  type: 'short_answer',
  required: true,
  scale_min: 1,
  scale_max: 5,
  scale_min_label: 'Poor',
  scale_max_label: 'Excellent',
  options: [],
});

const FeedbackFormBuilder: React.FC<FeedbackFormBuilderProps> = ({ event, onClose, onChanged }) => {
  const { confirm } = useFeedback();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [formMeta, setFormMeta] = useState<FeedbackFormRow | null>(null);
  const [eventStatus, setEventStatus] = useState<string>(event.event_status ?? 'Draft');
  const [versionNo, setVersionNo] = useState<number | null>(null);
  const [versionStatus, setVersionStatus] = useState<string | null>(null);

  useEffect(() => {
    setEventStatus(event.event_status ?? 'Draft');
  }, [event.id, event.event_status]);

  const [title, setTitle] = useState(`${event.title} — Feedback Form`);
  const [description, setDescription] = useState('Please share your honest feedback about this academic event.');
  const [deadline, setDeadline] = useState('');
  const [allowResubmission, setAllowResubmission] = useState(false);
  const [autoRecordAttendance, setAutoRecordAttendance] = useState(true);
  const [sections, setSections] = useState<FeedbackSectionInput[]>([
    { title: 'General Feedback', description: '', questions: [makeEmptyQuestion()] },
  ]);

  const [previewOpen, setPreviewOpen] = useState(false);
  const [dragRef, setDragRef] = useState<{ secIdx: number; qIdx: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const loadForm = useCallback(async () => {
    setLoading(true);
    setError(null);
    const { data, error: loadErr } = await fetchEventFormSchema(event.id, 'hod');
    if (loadErr) {
      setError(sanitizeErrorMessage(loadErr, 'Failed to load feedback form.'));
      setLoading(false);
      return;
    }
    setFormMeta(data.form);
    setVersionNo(data.versionNo);
    setVersionStatus(data.versionStatus);
    if (data.form) {
      setTitle(data.form.title);
      setDescription(data.form.description ?? '');
      setDeadline(toLocalDateTimeInputValue(data.form.submission_deadline));
      setAllowResubmission(Boolean(data.form.allow_resubmission));
      setAutoRecordAttendance(Boolean(data.form.auto_record_attendance));
      if (data.sections.length > 0) {
        setSections(data.sections);
      }
    }
    setLoading(false);
  }, [event.id]);

  useEffect(() => {
    loadForm();
  }, [loadForm]);

  const handleLoadNaacTemplate = () => {
    setError(null);
    setSections(buildStandardNaacTemplateSections());
    setSuccess('Loaded Standard NAAC-Oriented Template (4 sections, 18 questions). Review and click Save Draft or Publish.');
  };

  const updateSection = (secIdx: number, patch: Partial<FeedbackSectionInput>) => {
    setSections((prev) => prev.map((s, i) => (i === secIdx ? { ...s, ...patch } : s)));
  };

  const addSection = () => {
    setSections((prev) => [
      ...prev,
      { title: `Section ${prev.length + 1}`, description: '', questions: [makeEmptyQuestion()] },
    ]);
  };

  const removeSection = (secIdx: number) => {
    setSections((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== secIdx)));
  };

  const addQuestion = (secIdx: number) => {
    setSections((prev) =>
      prev.map((s, i) =>
        i === secIdx ? { ...s, questions: [...s.questions, makeEmptyQuestion()] } : s
      )
    );
  };

  const updateQuestion = (secIdx: number, qIdx: number, patch: Partial<FeedbackQuestionInput>) => {
    setSections((prev) =>
      prev.map((s, i) => {
        if (i !== secIdx) return s;
        return {
          ...s,
          questions: s.questions.map((q, j) => {
            if (j !== qIdx) return q;
            const next = { ...q, ...patch };
            if (patch.type && OPTION_TYPES.has(patch.type) && (!next.options || next.options.length === 0)) {
              next.options = [
                { label: 'Option 1', value: 'Option 1', score: null },
                { label: 'Option 2', value: 'Option 2', score: null },
              ];
            }
            if (patch.type && SCALE_TYPES.has(patch.type)) {
              next.scale_min = next.scale_min ?? 1;
              next.scale_max = next.scale_max ?? 5;
            }
            return next;
          }),
        };
      })
    );
  };

  const removeQuestion = (secIdx: number, qIdx: number) => {
    setSections((prev) =>
      prev.map((s, i) =>
        i === secIdx ? { ...s, questions: s.questions.filter((_, j) => j !== qIdx) } : s
      )
    );
  };

  const moveQuestion = (secIdx: number, fromIdx: number, toIdx: number) => {
    setSections((prev) =>
      prev.map((s, i) => {
        if (i !== secIdx) return s;
        if (toIdx < 0 || toIdx >= s.questions.length || fromIdx === toIdx) return s;
        const copy = [...s.questions];
        const [moved] = copy.splice(fromIdx, 1);
        copy.splice(toIdx, 0, moved);
        return { ...s, questions: copy };
      })
    );
  };

  const updateOption = (secIdx: number, qIdx: number, optIdx: number, patch: Partial<FeedbackOptionInput>) => {
    setSections((prev) =>
      prev.map((s, i) => {
        if (i !== secIdx) return s;
        return {
          ...s,
          questions: s.questions.map((q, j) => {
            if (j !== qIdx) return q;
            return {
              ...q,
              options: (q.options ?? []).map((o, k) => (k === optIdx ? { ...o, ...patch } : o)),
            };
          }),
        };
      })
    );
  };

  const addOption = (secIdx: number, qIdx: number) => {
    setSections((prev) =>
      prev.map((s, i) => {
        if (i !== secIdx) return s;
        return {
          ...s,
          questions: s.questions.map((q, j) => {
            if (j !== qIdx) return q;
            const n = (q.options?.length ?? 0) + 1;
            return { ...q, options: [...(q.options ?? []), { label: `Option ${n}`, value: `Option ${n}`, score: null }] };
          }),
        };
      })
    );
  };

  const removeOption = (secIdx: number, qIdx: number, optIdx: number) => {
    setSections((prev) =>
      prev.map((s, i) => {
        if (i !== secIdx) return s;
        return {
          ...s,
          questions: s.questions.map((q, j) => {
            if (j !== qIdx) return q;
            return { ...q, options: (q.options ?? []).filter((_, k) => k !== optIdx) };
          }),
        };
      })
    );
  };

  const validateSections = (): string | null => {
    if (!title.trim()) return 'Form title is required.';
    if (sections.length === 0) return 'At least one section is required.';
    let totalQuestions = 0;
    for (const s of sections) {
      if (!s.title.trim()) return 'Every section must have a title.';
      for (const q of s.questions) {
        totalQuestions += 1;
        if (!q.text.trim()) return `Empty question text found in "${s.title}".`;
        if (OPTION_TYPES.has(q.type) && (!q.options || q.options.filter((o) => o.label.trim()).length === 0)) {
          return `Add at least one option for "${q.text}".`;
        }
      }
    }
    if (totalQuestions === 0) return 'Add at least one question before saving.';
    return null;
  };

  const handleSaveDraft = async (silentSuccess = false): Promise<string | null> => {
    setError(null);
    setSuccess(null);
    const errMsg = validateSections();
    if (errMsg) {
      setError(errMsg);
      return null;
    }
    setSaving(true);
    const normalizedSections = sections.map((s) => ({
      title: s.title.trim(),
      description: s.description?.trim() || null,
      questions: s.questions.map((q) => ({
        key: q.key || null,
        text: q.text.trim(),
        type: q.type,
        required: Boolean(q.required),
        scale_min: SCALE_TYPES.has(q.type) ? (q.scale_min ?? 1) : null,
        scale_max: SCALE_TYPES.has(q.type) ? (q.scale_max ?? 5) : null,
        scale_min_label: SCALE_TYPES.has(q.type) ? q.scale_min_label || null : null,
        scale_max_label: SCALE_TYPES.has(q.type) ? q.scale_max_label || null : null,
        dimension: q.dimension || null,
        options: (OPTION_TYPES.has(q.type) || q.type === 'rating')
          ? (q.options ?? [])
              .filter((o) => o.label.trim())
              .map((o) => ({
                label: o.label.trim(),
                value: (o.value || o.label).trim(),
                score: o.score === undefined || o.score === null ? null : Number(o.score),
              }))
          : [],
      })),
    }));

    const { data, error: saveErr } = await saveEventFeedbackFormDraftRpc({
      activityId: event.id,
      title: title.trim(),
      description: description.trim() || null,
      deadline: fromLocalDateTimeInputValue(deadline),
      allowResubmission,
      autoRecordAttendance,
      sections: normalizedSections,
    });
    setSaving(false);

    if (saveErr) {
      setError(sanitizeErrorMessage(saveErr, 'Failed to save feedback form draft.'));
      return null;
    }
    if (!silentSuccess) {
      setSuccess('Feedback form draft saved.');
      await loadForm();
      onChanged();
    }
    return (data as any)?.form_id ?? null;
  };

  const handlePublish = async () => {
    const errMsg = validateSections();
    if (errMsg) {
      setError(errMsg);
      return;
    }
    const ok = await confirm({
      title: 'Publish Feedback Form',
      message: `Are you sure you want to publish the feedback form for "${event.title}"?`,
      confirmLabel: 'Yes, Publish',
      cancelLabel: 'Cancel',
      variant: 'primary',
    });
    if (!ok) return;
    const savedFormId = await handleSaveDraft(true);
    const targetFormId = savedFormId || formMeta?.id;
    if (!targetFormId) return;
    setSaving(true);
    setError(null);
    const { error: pubErr } = await publishEventFeedbackFormRpc(targetFormId);
    setSaving(false);
    if (pubErr) {
      setError(sanitizeErrorMessage(pubErr, 'Failed to publish feedback form.'));
      return;
    }
    if (eventStatus !== 'Published' && eventStatus !== 'Completed') {
      const pubEv = await confirm({
        title: 'Publish Event Too?',
        message: `Feedback form is published, but "${event.title}" is still ${eventStatus}. Students cannot see the event or form until the Event is Published. Publish the Event now?`,
        confirmLabel: 'Publish Event',
        cancelLabel: 'Keep As Is',
        variant: 'primary',
      });
      if (pubEv) {
        setSaving(true);
        const { error: evErr } = await setEventStatusRpc(event.id, 'Published');
        setSaving(false);
        if (evErr) {
          setError(sanitizeErrorMessage(evErr, 'Feedback form published, but failed to publish event.'));
          await loadForm();
          onChanged();
          return;
        }
        setEventStatus('Published');
        setSuccess('Feedback form AND event published successfully. Eligible students can now view both.');
        await loadForm();
        onChanged();
        return;
      }
      setSuccess(`Feedback form published. Note: "${event.title}" is still ${eventStatus}, so students cannot see it yet.`);
    } else {
      setSuccess('Feedback form published successfully.');
    }
    await loadForm();
    onChanged();
  };

  const handlePublishEventNow = async () => {
    const ok = await confirm({
      title: 'Publish Event',
      message: `Publish "${event.title}" now so eligible students can see the event and published feedback form?`,
      confirmLabel: 'Publish Event',
      cancelLabel: 'Cancel',
      variant: 'primary',
    });
    if (!ok) return;
    setSaving(true);
    setError(null);
    const { error: evErr } = await setEventStatusRpc(event.id, 'Published');
    setSaving(false);
    if (evErr) {
      setError(sanitizeErrorMessage(evErr, 'Failed to publish event.'));
      return;
    }
    setEventStatus('Published');
    setSuccess('Event published successfully. Eligible students can now view this event.');
    onChanged();
  };

  const handleCloseForm = async () => {
    if (!formMeta?.id) return;
    const ok = await confirm({
      title: 'Close Feedback Form',
      message: `Are you sure you want to close feedback submissions for "${event.title}"?`,
      confirmLabel: 'Yes, Close',
      cancelLabel: 'Cancel',
      variant: 'warning',
    });
    if (!ok) return;
    setSaving(true);
    setError(null);
    const { error: clErr } = await closeEventFeedbackFormRpc(formMeta.id);
    setSaving(false);
    if (clErr) {
      setError(sanitizeErrorMessage(clErr, 'Failed to close feedback form.'));
      return;
    }
    setSuccess('Feedback form closed for submissions.');
    await loadForm();
    onChanged();
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#CBD5E1] pb-3 dark:border-[#3B82F6]/20">
        <div>
          <h2 className="section-title">Feedback Form Builder — {event.title}</h2>
          <p className="mt-0.5 text-xs text-[#64748B] dark:text-[#8294BC]">
            Status: <strong>{formMeta?.status ?? 'Not Created'}</strong>
            {versionNo ? ` · Version v${versionNo} (${versionStatus})` : ''}
            {versionStatus === 'Published' && ' · Saving edits creates a new Draft version without altering submitted responses.'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={handleLoadNaacTemplate} className="btn-fintech-secondary text-xs">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" /> Use Standard NAAC Feedback Template
          </button>
          <button type="button" onClick={() => setPreviewOpen(true)} className="btn-fintech-secondary text-xs">
            <Eye className="h-3.5 w-3.5" aria-hidden="true" /> Preview
          </button>
          <button type="button" onClick={onClose} className="btn-inline-action text-xs">
            Close Builder
          </button>
        </div>
      </div>

      <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
        {NAAC_TEMPLATE_DISCLAIMER}
      </p>

      {eventStatus !== 'Published' && eventStatus !== 'Completed' && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2.5 text-xs text-rose-900 dark:border-rose-500/40 dark:bg-rose-950/40 dark:text-rose-100">
          <span>
            <strong>Hidden from Students:</strong> Event status is <strong>{eventStatus}</strong>. Students cannot see this event or its feedback form until the event is <strong>Published</strong>.
          </span>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handlePublishEventNow()}
            className="btn-fintech text-xs disabled:opacity-50"
          >
            Publish Event Now
          </button>
        </div>
      )}

      {error && <p role="alert" className="alert-error">{error}</p>}
      {success && <p role="status" className="alert-success">{success}</p>}

      {loading ? (
        <LoadingSkeleton rows={4} />
      ) : (
        <div className="space-y-4">
          <div className="card-fintech grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="fb-form-title" className="form-label">Form Title *</label>
              <input id="fb-form-title" value={title} onChange={(e) => setTitle(e.target.value)} className="w-full" maxLength={200} />
            </div>
            <div>
              <label htmlFor="fb-form-deadline" className="form-label">Submission Deadline (Optional)</label>
              <input id="fb-form-deadline" type="datetime-local" value={deadline} onChange={(e) => setDeadline(e.target.value)} className="w-full" />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="fb-form-desc" className="form-label">Form Description</label>
              <textarea id="fb-form-desc" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} className="w-full" maxLength={2000} />
            </div>
            <label className="inline-flex items-center gap-2 text-sm text-[#0B122C] dark:text-[#F4F7FF]">
              <input type="checkbox" checked={allowResubmission} onChange={(e) => setAllowResubmission(e.target.checked)} />
              Allow Resubmission
            </label>
            <label className="inline-flex items-center gap-2 text-sm text-[#0B122C] dark:text-[#F4F7FF]">
              <input type="checkbox" checked={autoRecordAttendance} onChange={(e) => setAutoRecordAttendance(e.target.checked)} />
              Record Event Attendance on Submit (Unverified until HOD/OTP)
            </label>
          </div>

          {sections.map((sec, secIdx) => (
            <div key={`sec-${secIdx}`} className="card-fintech space-y-3 border-l-4 border-l-[#2563EB] dark:border-l-[#00E5FF]">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex-1 min-w-[200px] space-y-2">
                  <input
                    aria-label={`Section ${secIdx + 1} title`}
                    placeholder="Section Title *"
                    value={sec.title}
                    onChange={(e) => updateSection(secIdx, { title: e.target.value })}
                    className="w-full font-semibold"
                  />
                  <input
                    aria-label={`Section ${secIdx + 1} description`}
                    placeholder="Section description (optional)"
                    value={sec.description ?? ''}
                    onChange={(e) => updateSection(secIdx, { description: e.target.value })}
                    className="w-full text-xs"
                  />
                </div>
                <button
                  type="button"
                  disabled={sections.length <= 1}
                  onClick={() => removeSection(secIdx)}
                  className="btn-inline-action text-rose-600 disabled:opacity-40 dark:text-rose-400"
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              <div className="space-y-3">
                {sec.questions.map((q, qIdx) => (
                  <div
                    key={`sec-${secIdx}-q-${qIdx}`}
                    draggable
                    onDragStart={() => setDragRef({ secIdx, qIdx })}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => {
                      if (dragRef && dragRef.secIdx === secIdx) {
                        moveQuestion(secIdx, dragRef.qIdx, qIdx);
                      }
                      setDragRef(null);
                    }}
                    className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3.5 space-y-3 dark:border-[#3B82F6]/25 dark:bg-[#0B122C]"
                  >
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                      <input
                        aria-label={`Question ${qIdx + 1} text`}
                        placeholder="Question text *"
                        value={q.text}
                        onChange={(e) => updateQuestion(secIdx, qIdx, { text: e.target.value })}
                        className="w-full sm:col-span-6"
                      />
                      <select
                        aria-label={`Question ${qIdx + 1} type`}
                        value={q.type}
                        onChange={(e) => updateQuestion(secIdx, qIdx, { type: e.target.value as FeedbackQuestionType })}
                        className="w-full sm:col-span-3"
                      >
                        {QUESTION_TYPE_OPTIONS.map((t) => (
                          <option key={t.value} value={t.value}>{t.label}</option>
                        ))}
                      </select>
                      <select
                        aria-label={`Question ${qIdx + 1} NAAC dimension`}
                        value={q.dimension ?? ''}
                        onChange={(e) => updateQuestion(secIdx, qIdx, { dimension: (e.target.value || null) as NaacDimension | null })}
                        className="w-full sm:col-span-3"
                      >
                        <option value="">No Tag</option>
                        <option value="SPEAKER">Speaker Evaluation</option>
                        <option value="CONTENT">Content &amp; Learning</option>
                        <option value="ORGANIZATION">Organization</option>
                        <option value="OVERALL">Overall Rating</option>
                        <option value="RECOMMENDATION">Recommendation</option>
                        <option value="COMMENT">Suggestion / Comment</option>
                      </select>
                    </div>

                    {SCALE_TYPES.has(q.type) && (
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        <input
                          type="number"
                          min={0}
                          max={5}
                          aria-label="Scale min"
                          placeholder="Min (e.g. 1)"
                          value={q.scale_min ?? 1}
                          onChange={(e) => updateQuestion(secIdx, qIdx, { scale_min: Number(e.target.value) })}
                        />
                        <input
                          type="number"
                          min={2}
                          max={10}
                          aria-label="Scale max"
                          placeholder="Max (e.g. 5)"
                          value={q.scale_max ?? 5}
                          onChange={(e) => updateQuestion(secIdx, qIdx, { scale_max: Number(e.target.value) })}
                        />
                        <input
                          aria-label="Min label"
                          placeholder="Min Label (Poor)"
                          value={q.scale_min_label ?? ''}
                          onChange={(e) => updateQuestion(secIdx, qIdx, { scale_min_label: e.target.value })}
                        />
                        <input
                          aria-label="Max label"
                          placeholder="Max Label (Excellent)"
                          value={q.scale_max_label ?? ''}
                          onChange={(e) => updateQuestion(secIdx, qIdx, { scale_max_label: e.target.value })}
                        />
                      </div>
                    )}

                    {(OPTION_TYPES.has(q.type) || q.type === 'rating') && (
                      <div className="space-y-1.5 pl-2">
                        {(q.options ?? []).map((opt, optIdx) => (
                          <div key={`opt-${optIdx}`} className="flex flex-wrap items-center gap-2">
                            <input
                              aria-label={`Option ${optIdx + 1} label`}
                              placeholder="Option label"
                              value={opt.label}
                              onChange={(e) => updateOption(secIdx, qIdx, optIdx, { label: e.target.value, value: e.target.value })}
                              className="flex-1 min-w-[160px] text-xs"
                            />
                            <input
                              type="number"
                              step="1"
                              aria-label={`Option ${optIdx + 1} numeric score`}
                              placeholder="Score (optional)"
                              value={opt.score ?? ''}
                              onChange={(e) => updateOption(secIdx, qIdx, optIdx, { score: e.target.value === '' ? null : Number(e.target.value) })}
                              className="w-28 text-xs"
                            />
                            <button
                              type="button"
                              onClick={() => removeOption(secIdx, qIdx, optIdx)}
                              className="btn-inline-action text-rose-600 dark:text-rose-400"
                              aria-label="Remove option"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        ))}
                        <button type="button" onClick={() => addOption(secIdx, qIdx)} className="btn-inline-action text-xs text-[#2563EB] dark:text-[#00E5FF]">
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add Option
                        </button>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E2E8F0] pt-2 dark:border-[#3B82F6]/20">
                      <label className="inline-flex items-center gap-2 text-xs font-medium text-[#0B122C] dark:text-[#F4F7FF]">
                        <input
                          type="checkbox"
                          checked={q.required}
                          onChange={(e) => updateQuestion(secIdx, qIdx, { required: e.target.checked })}
                        />
                        Required
                      </label>
                      <div className="inline-flex items-center gap-1">
                        <button type="button" onClick={() => moveQuestion(secIdx, qIdx, qIdx - 1)} disabled={qIdx === 0} className="btn-inline-action disabled:opacity-30" aria-label="Move question up">
                          <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button type="button" onClick={() => moveQuestion(secIdx, qIdx, qIdx + 1)} disabled={qIdx === sec.questions.length - 1} className="btn-inline-action disabled:opacity-30" aria-label="Move question down">
                          <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button type="button" onClick={() => removeQuestion(secIdx, qIdx)} className="btn-inline-action text-rose-600 dark:text-rose-400" aria-label="Delete question">
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              <button type="button" onClick={() => addQuestion(secIdx)} className="btn-fintech-secondary text-xs">
                <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add Question
              </button>
            </div>
          ))}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <button type="button" onClick={addSection} className="btn-fintech-secondary text-xs">
              <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add Section
            </button>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={saving} onClick={() => void handleSaveDraft()} className="btn-fintech-secondary text-xs sm:text-sm disabled:opacity-50">
                {saving ? 'Saving...' : 'Save Draft'}
              </button>
              <button type="button" disabled={saving} onClick={() => void handlePublish()} className="btn-fintech text-xs sm:text-sm disabled:opacity-50">
                {saving ? 'Publishing...' : 'Publish Form'}
              </button>
              {formMeta?.status === 'Published' && (
                <button type="button" disabled={saving} onClick={() => void handleCloseForm()} className="btn-inline-action text-xs sm:text-sm text-rose-600 hover:bg-rose-50 dark:text-rose-400">
                  Close Submissions
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      <ModalDialog open={previewOpen} onClose={() => setPreviewOpen(false)} title={`Preview: ${title}`} subtitle={event.title} maxWidthClass="max-w-3xl">
        <p className="text-xs text-[#475569] dark:text-[#B8C7E8]">{description}</p>
        <div className="space-y-4">
          {sections.map((s, si) => (
            <div key={`p-${si}`} className="rounded-xl border border-[#CBD5E1] p-4 space-y-3 dark:border-[#3B82F6]/25">
              <div>
                <h3 className="font-bold text-sm text-[#0B122C] dark:text-[#F4F7FF]">{s.title}</h3>
                {s.description && <p className="text-xs text-[#64748B] dark:text-[#8294BC]">{s.description}</p>}
              </div>
              {s.questions.map((q, qi) => (
                <div key={`p-${si}-${qi}`} className="space-y-1 text-sm">
                  <div className="font-medium text-[#0B122C] dark:text-[#F4F7FF]">
                    {qi + 1}. {q.text} {q.required && <span className="text-rose-500">*</span>}
                  </div>
                  {q.type === 'short_answer' && <input disabled placeholder="Short answer text" className="w-full opacity-70" />}
                  {q.type === 'long_answer' && <textarea disabled rows={2} placeholder="Long answer text" className="w-full opacity-70" />}
                  {q.type === 'dropdown' && (
                    <select disabled className="w-full opacity-70">
                      <option>Select an option</option>
                      {(q.options ?? []).map((o, oi) => <option key={oi}>{o.label}</option>)}
                    </select>
                  )}
                  {(q.type === 'multiple_choice' || q.type === 'checkboxes') && (
                    <div className="space-y-1 pl-2 text-xs text-[#475569] dark:text-[#B8C7E8]">
                      {(q.options ?? []).map((o, oi) => (
                        <div key={oi} className="flex items-center gap-2">
                          <input disabled type={q.type === 'checkboxes' ? 'checkbox' : 'radio'} />
                          <span>{o.label}{o.score !== null && o.score !== undefined ? ` (${o.score})` : ''}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {SCALE_TYPES.has(q.type) && (
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[#475569] dark:text-[#B8C7E8]">
                      <span>{q.scale_min_label || q.scale_min || 1}</span>
                      {Array.from({ length: Math.max(1, (q.scale_max ?? 5) - (q.scale_min ?? 1) + 1) }, (_, idx) => (
                        <span key={idx} className="rounded-md border border-[#CBD5E1] px-2.5 py-1 dark:border-[#3B82F6]/30">
                          {(q.scale_min ?? 1) + idx}
                        </span>
                      ))}
                      <span>{q.scale_max_label || q.scale_max || 5}</span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          ))}
        </div>
        <p className="text-[11px] italic text-[#64748B] dark:text-[#8294BC]">{NAAC_TEMPLATE_DISCLAIMER}</p>
      </ModalDialog>
    </div>
  );
};

export default FeedbackFormBuilder;
