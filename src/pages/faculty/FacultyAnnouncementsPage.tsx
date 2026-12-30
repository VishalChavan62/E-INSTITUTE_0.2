// src/pages/faculty/FacultyAnnouncementsPage.tsx
import React, { useCallback, useEffect, useState } from 'react';
import { Megaphone } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { AcademicLevel } from '../../lib/adminHelpers';
import { mutateWithOptionalScope } from '../../lib/hodHelpers';
import { FacultyAllocation, getCurrentFacultyContext } from '../../lib/facultyHelpers';
import { sanitizeErrorMessage } from '../../lib/security';
import { SemesterMigrationNotice } from '../../components/common/SemesterSelect';
import {
  fetchSemestersSafe,
  formatAcademicYearLabel,
  formatSemesterLabel,
  SemesterRow,
  validateYearSemesterCombination,
} from '../../lib/semesterHelpers';
import PageHeader from '../../components/ui/PageHeader';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';

const FacultyAnnouncementsPage: React.FC = () => {
  const { role, user } = React.useContext(AuthContext);
  const [facultyId, setFacultyId] = useState<string | null>(null);
  const [facultyLevel, setFacultyLevel] = useState<AcademicLevel | null>(null);
  const [allocations, setAllocations] = useState<FacultyAllocation[]>([]);
  const [selectedAllocId, setSelectedAllocId] = useState('');
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semMigrationPending, setSemMigrationPending] = useState(false);
  const [announcements, setAnnouncements] = useState<any[]>([]);

  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [isPublished, setIsPublished] = useState(true);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<any | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    const ctx = await getCurrentFacultyContext(user?.email);
    if (ctx.error || !ctx.facultyId) {
      setError(sanitizeErrorMessage(ctx.error, 'Faculty profile not found.'));
      setLoading(false);
      return;
    }

    setFacultyId(ctx.facultyId);
    setFacultyLevel(ctx.academicLevel);
    setAllocations(ctx.allocations);

    const [annRes, semRes] = await Promise.all([
      supabase
        .from('announcements')
        .select('id,title,content,year,branch,semester,class_name,is_published,created_at')
        .eq('faculty_id', ctx.facultyId)
        .order('created_at', { ascending: false }),
      fetchSemestersSafe(),
    ]);

    setSemesters(semRes.data);
    setSemMigrationPending(semRes.migrationPending);
    if (annRes.error || semRes.error) {
      setError(semRes.error || sanitizeErrorMessage(annRes.error, 'Failed to load announcements.'));
    } else {
      setAnnouncements(annRes.data ?? []);
    }
    setLoading(false);
  }, [user?.email]);

  useEffect(() => {
    if (role === 'FACULTY') loadData();
  }, [role, loadData]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!facultyId) return;
    setError(null);
    setSuccess(null);

    const alloc = allocations.find((a) => a.id === selectedAllocId);
    const comboCheck = validateYearSemesterCombination(
      alloc?.year,
      alloc?.semester,
      semesters,
      { allowEmptyPair: true, academicLevel: alloc?.academic_level ?? facultyLevel }
    );
    if (!comboCheck.valid) {
      setError(comboCheck.error || 'Selected target allocation does not have a valid Academic Year and Semester.');
      return;
    }
    setSaving(true);
    let insErr: any = null;
    if (alloc) {
      const r = await mutateWithOptionalScope(
        {
          faculty_id: facultyId,
          title: title.trim(),
          content: content.trim(),
          year: comboCheck.year,
          branch: alloc.branch ?? null,
          semester: comboCheck.semester,
          class_name: alloc.class_name ?? null,
          is_published: isPublished,
        },
        {
          branchId: alloc.branch_id ?? null,
          academicLevel: alloc.academic_level ?? facultyLevel ?? null,
        },
        async (finalPayload) => await supabase.from('announcements').insert(finalPayload)
      );
      insErr = r.error;
    } else {
      // Never write an all-null global wildcard; fan out one scoped row per unique assigned class
      const seenTargets = new Set<string>();
      const targets = allocations.filter((a) => {
        const key = `${a.branch_id ?? ''}|${a.academic_level ?? ''}|${a.branch ?? ''}|${a.year ?? ''}|${a.semester ?? ''}|${a.class_name ?? ''}`;
        if (seenTargets.has(key)) return false;
        seenTargets.add(key);
        return true;
      });
      if (targets.length === 0) {
        setSaving(false);
        setError('No active class allocations found. Select a specific target class before posting.');
        return;
      }
      for (const t of targets) {
        const tCombo = validateYearSemesterCombination(t.year, t.semester, semesters, {
          allowEmptyPair: true,
          academicLevel: t.academic_level ?? facultyLevel,
        });
        const r = await mutateWithOptionalScope(
          {
            faculty_id: facultyId,
            title: title.trim(),
            content: content.trim(),
            year: tCombo.valid ? tCombo.year : t.year ?? null,
            branch: t.branch ?? null,
            semester: tCombo.valid ? tCombo.semester : t.semester ?? null,
            class_name: t.class_name ?? null,
            is_published: isPublished,
          },
          {
            branchId: t.branch_id ?? null,
            academicLevel: t.academic_level ?? facultyLevel ?? null,
          },
          async (finalPayload) => await supabase.from('announcements').insert(finalPayload)
        );
        if (r.error) {
          insErr = r.error;
          break;
        }
      }
    }
    setSaving(false);

    if (insErr) {
      setError(sanitizeErrorMessage(insErr, 'Failed to save announcement.'));
      return;
    }

    setSuccess(isPublished ? 'Announcement published.' : 'Draft announcement saved.');
    setTitle('');
    setContent('');
    setSelectedAllocId('');
    loadData();
  };

  const togglePublish = async (id: string, current: boolean) => {
    setError(null);
    setSuccess(null);
    setTogglingId(id);
    const { error: updErr } = await supabase
      .from('announcements')
      .update({ is_published: !current })
      .eq('id', id);
    setTogglingId(null);
    if (updErr) setError(sanitizeErrorMessage(updErr, 'Failed to update status.'));
    else {
      setSuccess(!current ? 'Announcement published.' : 'Announcement moved to drafts.');
      loadData();
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    const { error: delErr } = await supabase.from('announcements').delete().eq('id', deleteTarget.id);
    setDeleting(false);
    if (delErr) {
      setDeleteError(sanitizeErrorMessage(delErr, 'Failed to delete announcement.'));
      return;
    }
    setDeleteTarget(null);
    setSuccess('Announcement deleted.');
    loadData();
  };

  if (role !== 'FACULTY') return <p className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Announcements"
        subtitle="Create and publish announcements for your assigned classes."
        badge={<span className="badge-amethyst tabular-nums">{announcements.length} notices</span>}
        backTo="/faculty"
        backLabel="Back to Dashboard"
      />

      <SemesterMigrationNotice show={semMigrationPending} />
      {error && <p role="alert" className="alert-error">{error}</p>}
      {success && <p role="status" className="alert-success">{success}</p>}

      <form onSubmit={handleCreate} className="no-print space-y-4 card-fintech">
        <h2 className="section-title">New Announcement</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="faculty-ann-title" className="form-label">Announcement Title *</label>
            <input
              id="faculty-ann-title"
              required
              placeholder="e.g. Unit Test-2 Schedule"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full"
            />
          </div>
          <div>
            <label htmlFor="faculty-ann-class" className="form-label">Target Class</label>
            <select
              id="faculty-ann-class"
              value={selectedAllocId}
              onChange={(e) => setSelectedAllocId(e.target.value)}
              className="w-full"
            >
              <option value="">All Assigned Classes</option>
              {allocations.map((a) => (
                <option key={a.id} value={a.id}>
                  {`${a.academic_level ? `[${a.academic_level === 'DEGREE' ? 'Deg' : 'Dip'}] ` : ''}${formatAcademicYearLabel(a.year, 'short')} ${a.branch} ${formatSemesterLabel(a.semester, semesters, 'short')} ${a.class_name}`}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div>
          <label htmlFor="faculty-ann-content" className="form-label">Announcement Content *</label>
          <textarea
            id="faculty-ann-content"
            required
            placeholder="Write announcement details..."
            value={content}
            onChange={(e) => setContent(e.target.value)}
            className="w-full"
            rows={3}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <label className="flex items-center gap-2 text-sm font-medium text-[#475569] dark:text-[#B8C7E8] cursor-pointer">
            <input
              type="checkbox"
              checked={isPublished}
              onChange={(e) => setIsPublished(e.target.checked)}
              className="h-4 w-4 rounded accent-[#2563EB] dark:accent-[#00E5FF]"
            />
            Publish immediately
          </label>
          <button type="submit" disabled={saving} className="btn-fintech disabled:opacity-50">
            {saving ? 'Saving...' : isPublished ? 'Create & Publish' : 'Save Draft'}
          </button>
        </div>
      </form>

      {loading ? (
        <LoadingSkeleton rows={4} />
      ) : announcements.length === 0 ? (
        <EmptyState
          icon={Megaphone}
          title="No announcements yet"
          message="Publish a notice above to communicate with your allocated classes."
        />
      ) : (
        <div className="table-shell" role="region" aria-label="Faculty announcements" tabIndex={0}>
          <table className="min-w-[680px]">
            <caption className="sr-only">Faculty class announcements</caption>
            <thead>
              <tr>
                <th scope="col">Title</th>
                <th scope="col">Content</th>
                <th scope="col">Target Class</th>
                <th scope="col">Status</th>
                <th scope="col" className="no-print text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {announcements.map((a) => (
                <tr key={a.id}>
                  <td className="font-semibold text-[#0B122C] dark:text-[#F4F7FF]">{a.title}</td>
                  <td className="text-[#475569] dark:text-[#B8C7E8] max-w-md">{a.content}</td>
                  <td className="text-[#475569] dark:text-[#B8C7E8] whitespace-nowrap">
                    {a.class_name ? `${a.year} ${a.branch} ${a.class_name}` : 'All'}
                  </td>
                  <td>
                    <span className={a.is_published ? 'badge-green' : 'badge-amber'}>
                      {a.is_published ? 'Published' : 'Draft'}
                    </span>
                  </td>
                  <td className="no-print whitespace-nowrap text-right">
                    <div className="inline-flex items-center justify-end gap-1">
                      <button
                        type="button"
                        disabled={togglingId === a.id}
                        onClick={() => togglePublish(a.id, a.is_published)}
                        className="btn-inline-action text-[#2563EB] hover:bg-[#EFF6FF] disabled:opacity-50 dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                      >
                        {a.is_published ? 'Unpublish' : 'Publish'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDeleteError(null);
                          setDeleteTarget(a);
                        }}
                        className="btn-inline-action text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => {
          setDeleteTarget(null);
          setDeleteError(null);
        }}
        onConfirm={confirmDelete}
        title="Delete Announcement"
        message={`Are you sure you want to delete "${deleteTarget?.title ?? ''}"?`}
        confirmLabel="Delete Announcement"
        variant="danger"
        loading={deleting}
        error={deleteError}
      />
    </div>
  );
};

export default FacultyAnnouncementsPage;
