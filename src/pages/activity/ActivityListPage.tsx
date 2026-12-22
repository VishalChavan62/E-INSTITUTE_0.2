// src/pages/activity/ActivityListPage.tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity, PlusCircle } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { escapeHtml, isSafeStorageOrHttpUrl, sanitizeErrorMessage } from '../../lib/security';
import { downloadTableExcel, triggerBlobDownload } from '../../lib/exportUtils';
import { openStorageFile } from '../../lib/facultyHelpers';
import {
  AcademicLevel,
  BranchRow,
  fetchBranchesSafe,
  isMissingColumnError,
  resolveRecordBranch,
} from '../../lib/adminHelpers';
import { loadReportImages, resolveReportMetadata } from '../../lib/reportFormatters';
import { BranchSelect, CourseTypeSelect } from '../../components/common/BranchSubjectSelect';
import PdfPrintButtons from '../../components/common/PdfPrintButtons';
import PageHeader from '../../components/ui/PageHeader';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';

type ListView = 'ALL' | 'WEEK' | 'SEMESTER';

const parseLocalDate = (dateStr: string) => new Date(`${dateStr}T00:00:00`);

const getWeekLabel = (dateStr: string) => {
  const d = parseLocalDate(dateStr);
  const startOfYear = new Date(d.getFullYear(), 0, 1);
  const weekNo = Math.ceil(((d.getTime() - startOfYear.getTime()) / 86400000 + startOfYear.getDay() + 1) / 7);
  return `${d.getFullYear()} - Week ${weekNo}`;
};

const getSemesterLabel = (dateStr: string) => {
  const d = parseLocalDate(dateStr);
  const month = d.getMonth() + 1;
  return `${d.getFullYear()} - ${month <= 6 ? 'Even Semester (Jan-Jun)' : 'Odd Semester (Jul-Dec)'}`;
};

const isSafeMediaUrl = (url: string): boolean =>
  url.startsWith('https://') || url.startsWith('http://') || url.startsWith('/');

const ActivityListPage: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  const [activities, setActivities] = useState<any[]>([]);
  const [photoSignedUrls, setPhotoSignedUrls] = useState<Record<string, string>>({});
  const [viewMode, setViewMode] = useState<ListView>('ALL');
  const [selectedGroup, setSelectedGroup] = useState('');
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [courseFilter, setCourseFilter] = useState<'ALL' | AcademicLevel>('ALL');
  const [branchFilterId, setBranchFilterId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [busyPhotoPath, setBusyPhotoPath] = useState<string | null>(null);
  const retriedPhotoPathsRef = useRef<Set<string>>(new Set());

  const [deleteTarget, setDeleteTarget] = useState<any | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const loadActivities = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [actRes, branchRes] = await Promise.all([
      (async (): Promise<{ data: any[] | null; error: any }> => {
        const res = await supabase
          .from('activities')
          .select('id,title,speaker_name,activity_date,event_time,target_branch,branch_id,academic_level,guest_details,photo_urls')
          .order('activity_date', { ascending: false });
        if (res.error && isMissingColumnError(res.error)) {
          return await supabase
            .from('activities')
            .select('id,title,speaker_name,activity_date,event_time,target_branch,guest_details,photo_urls')
            .order('activity_date', { ascending: false });
        }
        return res;
      })(),
      fetchBranchesSafe(),
    ]);
    setBranches(branchRes.data);
    const { data, error: fetchErr } = actRes;

    if (fetchErr) {
      setError(sanitizeErrorMessage(fetchErr, 'Failed to load activities.'));
      setLoading(false);
      return;
    }

    const list = data ?? [];
    setActivities(list);

    // Resolve signed URLs for uploaded photos while validating and deduplicating paths
    const urlMap: Record<string, string> = {};
    const pathSet = new Set<string>();
    list.forEach((act) => {
      if (Array.isArray(act.photo_urls)) {
        act.photo_urls.forEach((p: string) => {
          if (!p || !isSafeStorageOrHttpUrl(p)) return;
          if (/^https?:\/\//i.test(p.trim())) {
            urlMap[p] = p.trim();
          } else {
            pathSet.add(p.trim());
          }
        });
      }
    });

    const allPaths = Array.from(pathSet);
    if (allPaths.length > 0) {
      const { data: signedData, error: signErr } = await supabase.storage
        .from('e-institute-files')
        .createSignedUrls(allPaths, 3600);
      if (signErr) {
        setError(sanitizeErrorMessage(signErr, 'Unable to load activity photo previews.'));
      }
      let missingCount = 0;
      (signedData ?? []).forEach((item: any) => {
        if (item?.path && item?.signedUrl && isSafeStorageOrHttpUrl(item.signedUrl)) {
          urlMap[item.path] = item.signedUrl;
        } else if (item?.error) {
          missingCount += 1;
        }
      });
      if (!signErr && missingCount > 0) {
        setError(`${missingCount} event photo(s) could not be loaded. They may have been removed or lack Storage access permissions.`);
      }
    }
    retriedPhotoPathsRef.current.clear();
    setPhotoSignedUrls(urlMap);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (role === 'ACTIVITY_COORDINATOR') loadActivities();
  }, [role, loadActivities]);

  const groupOptions = useMemo(() => {
    if (viewMode === 'ALL') return [];
    const set = new Set<string>();
    activities.forEach((a) => {
      if (!a.activity_date) return;
      set.add(viewMode === 'WEEK' ? getWeekLabel(a.activity_date) : getSemesterLabel(a.activity_date));
    });
    return Array.from(set);
  }, [activities, viewMode]);

  const filteredActivities = useMemo(() => {
    const selectedBranchObj = branches.find((b) => b.id === branchFilterId) ?? null;
    return activities.filter((a) => {
      if (viewMode !== 'ALL' && selectedGroup) {
        if (!a.activity_date) return false;
        const label = viewMode === 'WEEK' ? getWeekLabel(a.activity_date) : getSemesterLabel(a.activity_date);
        if (label !== selectedGroup) return false;
      }
      if (courseFilter !== 'ALL' || branchFilterId) {
        const resolved = resolveRecordBranch(
          { branch_id: a.branch_id ?? null, academic_level: a.academic_level ?? null, branchName: a.target_branch ?? null },
          branches
        );
        const effLevel = a.academic_level ?? resolved?.academic_level ?? null;
        if (courseFilter !== 'ALL' && effLevel && effLevel !== courseFilter) return false;
        if (branchFilterId) {
          const matchesId = (resolved?.id && resolved.id === branchFilterId) || a.branch_id === branchFilterId;
          const matchesName =
            selectedBranchObj &&
            a.target_branch &&
            String(a.target_branch).trim().toLowerCase() === selectedBranchObj.branch_name.trim().toLowerCase();
          if (!matchesId && !matchesName) return false;
        }
      }
      return true;
    });
  }, [activities, viewMode, selectedGroup, branches, courseFilter, branchFilterId]);

  const activeBranchObj = useMemo(
    () => branches.find((b) => b.id === branchFilterId) ?? null,
    [branches, branchFilterId]
  );

  const confirmDelete = async () => {
    if (deleting || !deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    const pathsToRemove = Array.isArray(deleteTarget.photo_urls)
      ? deleteTarget.photo_urls.filter((p: string) => Boolean(p) && !p.startsWith('http'))
      : [];
    const { error: delErr } = await supabase.from('activities').delete().eq('id', deleteTarget.id);
    setDeleting(false);
    if (delErr) {
      setDeleteError(sanitizeErrorMessage(delErr, 'Failed to delete activity.'));
      return;
    }
    if (pathsToRemove.length > 0) {
      await supabase.storage.from('e-institute-files').remove(pathsToRemove).catch(() => { });
    }
    setDeleteTarget(null);
    setSuccess('Activity removed.');
    loadActivities();
  };

  const handlePhotoLoadError = async (path: string) => {
    const clean = path.trim();
    if (!clean || /^https?:\/\//i.test(clean) || retriedPhotoPathsRef.current.has(clean)) {
      return;
    }
    retriedPhotoPathsRef.current.add(clean);
    const { data, error: reSignErr } = await supabase.storage
      .from('e-institute-files')
      .createSignedUrl(clean, 3600);
    if (!reSignErr && data?.signedUrl && isSafeStorageOrHttpUrl(data.signedUrl)) {
      setPhotoSignedUrls((prev) => ({ ...prev, [clean]: data.signedUrl }));
    }
  };

  const handleGenerateExcelReport = () => {
    setError(null);
    void downloadTableExcel({
      title: `Campus Activity Report (${viewMode})`,
      filtersSummary: selectedGroup || undefined,
      columns: ['Title', 'Speaker Name', 'Event Date', 'Event Time', 'Guest Details', 'Photos'],
      rows: filteredActivities.map((a) => [
        a.title ?? '',
        a.speaker_name ?? '',
        a.activity_date ?? '',
        String(a.event_time ?? '').slice(0, 5),
        a.guest_details ?? '',
        Array.isArray(a.photo_urls) && a.photo_urls.length > 0
          ? `${a.photo_urls.length} photo(s) attached`
          : 'None',
      ]),
      filename: `activity_report_${viewMode.toLowerCase()}`,
      sheetName: 'Activities Report',
    }).catch((err) => setError(sanitizeErrorMessage(err, 'Failed to export Excel report.')));
  };

  const handleGenerateHtmlReport = async () => {
    setError(null);
    try {
    const safeMode = escapeHtml(viewMode);
    const meta = resolveReportMetadata({
      title: `Activity Photo Report (${viewMode})`,
      academicLevel: 'ALL',
      periodLabel: selectedGroup || undefined,
      columns: ['Title', 'Speaker Name', 'Event Date', 'Event Time', 'Guest Details', 'Photos'],
      rows: filteredActivities.map((a) => [
        a.title ?? '-',
        a.speaker_name ?? '-',
        a.activity_date ?? '-',
        String(a.event_time ?? '').slice(0, 5) || '-',
        a.guest_details ?? '-',
        `${(a.photo_urls ?? []).length} photo(s)`,
      ]),
    });
    const assets = await loadReportImages();
    const headerBannerHtml = assets.degreeBannerDataUrl
      ? `<div style="text-align:center;margin-bottom:10pt;"><img src="${assets.degreeBannerDataUrl}" alt="AMRIT Letterhead Banner" style="width:100%;max-width:100%;height:auto;display:block;margin:0 auto;" /></div>`
      : `<div style="text-align:center;border-bottom:1.5pt solid #000;padding-bottom:6pt;margin-bottom:10pt;"><div style="font-size:10pt;">${escapeHtml(meta.mantraLine)} &middot; ${escapeHtml(meta.trustLine)}</div><div style="font-size:14pt;font-weight:bold;">${escapeHtml(meta.instituteTitle)}</div></div>`;
    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(meta.reportTitle)}</title>
  <style>
    @page { size: A4 portrait; margin: 14mm; }
    body, p, div, td, th, h1, h2 { font-family: "Times New Roman", Times, serif; color: #000000; }
    p { text-align: justify; line-height: 1.45; }
  </style>
</head>
<body style="font-family:'Times New Roman',Times,serif;padding:20px;color:#000000;">
  ${headerBannerHtml}
  <table style="width:100%;border-collapse:collapse;border:none;margin-bottom:8pt;">
    <tr>
      <td style="border:none;font-size:12pt;font-weight:bold;text-align:left;">DEPARTMENT : - ${escapeHtml(meta.departmentHeading)}</td>
      <td style="border:none;font-size:12pt;font-weight:bold;text-align:right;">DATE:- ${escapeHtml(meta.dateDisplay)}</td>
    </tr>
  </table>
  <div style="text-align:center;font-size:12pt;font-weight:bold;margin:8pt 0 6pt 0;text-transform:uppercase;">
    TITLE:- E-INSTITUTE ACTIVITY PHOTO REPORT (${safeMode})
  </div>
  <p style="font-size:11pt;text-align:justify;margin:6pt 0 12pt 0;">
    ${escapeHtml(meta.summaryParagraph)}
  </p>
  ${filteredActivities
        .map(
          (a) => `
    <div style="border:1pt solid #000000;padding:10pt;margin-bottom:12pt;page-break-inside:avoid;">
      <div style="font-size:11.5pt;font-weight:bold;margin-bottom:4pt;">${escapeHtml(a.title ?? '')}</div>
      <p style="margin:2pt 0;font-size:10.5pt;text-align:justify;"><strong>Speaker:</strong> ${escapeHtml(a.speaker_name ?? '-')} &nbsp;|&nbsp; <strong>Date &amp; Time:</strong> ${escapeHtml(a.activity_date ?? '')} ${escapeHtml(String(a.event_time ?? '').slice(0, 5))}</p>
      <p style="margin:2pt 0 6pt 0;font-size:10.5pt;text-align:justify;"><strong>Guest Details:</strong> ${escapeHtml(a.guest_details ?? '-')}</p>
      <div>
        ${(a.photo_urls ?? [])
              .map((p: string) => {
                const rawSrc = photoSignedUrls[p] || p;
                if (!isSafeMediaUrl(rawSrc)) return '';
                return `<img src="${escapeHtml(rawSrc)}" alt="Event Photo" style="max-width: 190px; max-height: 140px; margin-right: 8px; border: 0.5pt solid #444;" />`;
              })
              .join('')}
      </div>
    </div>`
        )
        .join('')}
</body>
</html>`;
    const blob = new Blob([html], { type: 'text/html;charset=utf-8;' });
    triggerBlobDownload(blob, `activity_report_${viewMode.toLowerCase()}.html`);
    } catch (err) {
      setError(sanitizeErrorMessage(err, 'Failed to generate HTML photo report.'));
    }
  };

  if (role !== 'ACTIVITY_COORDINATOR') {
    return <p className="alert-error">Access denied.</p>;
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Activity List & Reports"
        subtitle="Browse campus events and export Excel, HTML photo, or PDF reports."
        badge={<span className="badge-amethyst tabular-nums">{filteredActivities.length} events</span>}
        backTo="/activity-coordinator"
        backLabel="Back to Dashboard"
        actions={
          <Link to="/activity-coordinator/add" className="btn-fintech text-xs sm:text-sm">
            <PlusCircle className="h-4 w-4" /> Add Activity
          </Link>
        }
      />

      {error && <p role="alert" className="alert-error">{error}</p>}
      {success && <p role="status" className="alert-success">{success}</p>}

      {/* View Filter & Report Generation */}
      <div className="no-print flex flex-wrap items-center justify-between gap-3 card-fintech">
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter activities by view mode"
            value={viewMode}
            onChange={(e) => {
              setViewMode(e.target.value as ListView);
              setSelectedGroup('');
            }}
          >
            <option value="ALL">All Activities</option>
            <option value="WEEK">Week-wise Activity List</option>
            <option value="SEMESTER">Semester-wise Activity List</option>
          </select>

          {viewMode !== 'ALL' && (
            <select
              aria-label="Filter activities by group"
              value={selectedGroup}
              onChange={(e) => setSelectedGroup(e.target.value)}
            >
              <option value="">All {viewMode === 'WEEK' ? 'Weeks' : 'Semesters'}</option>
              {groupOptions.map((g) => (
                <option key={g} value={g}>{g}</option>
              ))}
            </select>
          )}

          <div className="w-40">
            <CourseTypeSelect
              id="act-list-level"
              mode="filter"
              value={courseFilter}
              onChange={(lvl) => {
                setCourseFilter((lvl || 'ALL') as 'ALL' | AcademicLevel);
                setBranchFilterId('');
              }}
            />
          </div>
          <div className="w-48">
            <BranchSelect
              id="act-list-branch"
              mode="filter"
              valueKey="id"
              value={branchFilterId}
              onChange={(bId) => setBranchFilterId(bId)}
              branches={branches}
              academicLevel={courseFilter}
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={filteredActivities.length === 0}
            onClick={handleGenerateExcelReport}
            className="btn-fintech text-xs sm:text-sm disabled:opacity-50"
          >
            Download Excel Report
          </button>
          <button
            type="button"
            disabled={filteredActivities.length === 0}
            onClick={handleGenerateHtmlReport}
            className="btn-fintech-secondary text-xs sm:text-sm disabled:opacity-50"
          >
            Download Photo Report (HTML)
          </button>
          <PdfPrintButtons
            title={`Activity Report (${viewMode})`}
            academicLevel={courseFilter}
            department={activeBranchObj?.branch_name ?? null}
            branchId={branchFilterId || null}
            branches={branches}
            periodLabel={selectedGroup || (viewMode !== 'ALL' ? viewMode : 'All Activities')}
            subtitle={selectedGroup || undefined}
            columns={['Title', 'Speaker Name', 'Event Date', 'Event Time', 'Guest Details', 'Photos']}
            rows={filteredActivities.map((a) => [
              a.title,
              a.speaker_name ?? '-',
              a.activity_date,
              a.event_time?.slice(0, 5) ?? '-',
              a.guest_details ?? '-',
              `${(a.photo_urls ?? []).length} photo(s)`,
            ])}
            filename={`activity_report_${viewMode.toLowerCase()}`}
          />
        </div>
      </div>

      {loading ? (
        <LoadingSkeleton rows={4} />
      ) : filteredActivities.length === 0 ? (
        <EmptyState
          icon={Activity}
          title="No activities found"
          message="No campus events match the selected filter."
          action={
            <Link to="/activity-coordinator/add" className="btn-fintech text-xs">
              <PlusCircle className="h-3.5 w-3.5" /> Add Activity
            </Link>
          }
        />
      ) : (
        <div className="space-y-4">
          {filteredActivities.map((act) => (
            <div key={act.id} className="card-fintech space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="section-title">{act.title}</h2>
                  <p className="text-xs sm:text-sm text-[#475569] dark:text-[#B8C7E8] mt-1">
                    {`Speaker: ${act.speaker_name ?? '-'} · Date: ${act.activity_date} · Time: ${act.event_time?.slice(0, 5) ?? '-'}`}
                  </p>
                  {act.guest_details && (
                    <p className="mt-1 text-xs sm:text-sm text-[#64748B] dark:text-[#8294BC]">{`Guest Details: ${act.guest_details}`}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setDeleteError(null);
                    setDeleteTarget(act);
                  }}
                  className="no-print btn-inline-action text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                >
                  Delete
                </button>
              </div>

              {Array.isArray(act.photo_urls) && act.photo_urls.length > 0 && (
                <div className="flex flex-wrap gap-3 pt-2">
                  {act.photo_urls.map((path: string, idx: number) => {
                    const url = photoSignedUrls[path] ?? photoSignedUrls[path?.trim?.() ?? ''];
                    return url ? (
                      <button
                        key={`${path}-${idx}`}
                        type="button"
                        disabled={busyPhotoPath !== null}
                        aria-label={`Open photo ${idx + 1} for ${act.title}`}
                        onClick={() => {
                          setError(null);
                          setBusyPhotoPath(path);
                          void openStorageFile(path)
                            .catch((err) => setError(sanitizeErrorMessage(err, 'Unable to open photo.')))
                            .finally(() => setBusyPhotoPath(null));
                        }}
                        className="group overflow-hidden rounded-xl border border-[#CBD5E1] transition hover:border-[#2563EB] focus:outline-none focus:ring-2 focus:ring-[#2563EB] disabled:opacity-60 dark:border-[#1E3A8A] dark:hover:border-[#00E5FF]"
                      >
                        <img
                          src={url}
                          alt={act.title}
                          onError={() => {
                            void handlePhotoLoadError(path);
                          }}
                          className="h-24 w-32 object-cover shadow-glass-sm"
                        />
                      </button>
                    ) : null;
                  })}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => {
          setDeleteTarget(null);
          setDeleteError(null);
        }}
        onConfirm={confirmDelete}
        title="Delete Activity"
        message={`Are you sure you want to delete "${deleteTarget?.title ?? ''}"?`}
        confirmLabel="Delete Activity"
        variant="danger"
        loading={deleting}
        error={deleteError}
      />
    </div>
  );
};

export default ActivityListPage;
