// src/pages/hod/HodReportFormatsPage.tsx
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FileSpreadsheet } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { fetchBranchesSafe, isMissingColumnError } from '../../lib/adminHelpers';
import { getCurrentHodScope, HodBranchScope, matchesHodRecordScope, mutateWithOptionalScope, resolveHodTargetBranch } from '../../lib/hodHelpers';
import { LockedHodBranchField } from '../../components/common/BranchSubjectSelect';
import { ReportTemplateRecord } from '../../lib/reportGenerator';
import { sanitizeErrorMessage, sanitizeReportHtmlTemplate, validateUploadFileAsync } from '../../lib/security';
import PageHeader from '../../components/ui/PageHeader';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';

const MAX_TEMPLATE_BYTES = 5 * 1024 * 1024;

const CATEGORIES = [
  'STUDENT_REPORT',
  'STUDENT_DEFAULTER',
  'FACULTY_LIST',
  'FACULTY_DEFAULTER',
  'CLASS_WISE',
  'SEMESTER_WISE',
  'WEEK_WISE',
  'MONTH_WISE',
  'YEAR_WISE',
  'BRANCH_WISE',
  'DAY_WISE',
  'LAB_WISE',
] as const;

const HodReportFormatsPage: React.FC = () => {
  const { role, user } = React.useContext(AuthContext);
  const [hodScope, setHodScope] = useState<HodBranchScope | null>(null);
  const [selectedBranchId, setSelectedBranchId] = useState('');
  const [templates, setTemplates] = useState<ReportTemplateRecord[]>([]);
  const [name, setName] = useState('');
  const [category, setCategory] = useState<string>('STUDENT_REPORT');
  const [file, setFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<ReportTemplateRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const fetchTemplates = useCallback(async () => {
    setLoading(true);
    setError(null);
    const branchRes = await fetchBranchesSafe();
    const branchRows = branchRes.data;
    const scope = await getCurrentHodScope(branchRows);
    setHodScope(scope);

    if (scope.invalid || !scope.branchName) {
      setError(scope.error || 'Your HOD account lacks an active branch assignment.');
      setTemplates([]);
      setLoading(false);
      return;
    }

    let { data, error: fetchErr } = await supabase
      .from('report_templates')
      .select('id,name,report_category,file_name,file_type,template_schema,branch,branch_id,academic_level')
      .order('created_at', { ascending: false });

    if (fetchErr && isMissingColumnError(fetchErr)) {
      const legacy = await supabase
        .from('report_templates')
        .select('id,name,report_category,file_name,file_type,template_schema')
        .order('created_at', { ascending: false });
      data = legacy.data as any;
      fetchErr = legacy.error;
    }

    if (fetchErr) {
      setError(sanitizeErrorMessage(fetchErr, 'Failed to load report templates.'));
    } else {
      const allRows = ((data as any[]) ?? []);
      const scopedRows = allRows.filter((tpl) => {
        if (!tpl.branch && !tpl.branch_id && !tpl.academic_level) return true;
        return matchesHodRecordScope(tpl, scope, branchRows);
      });
      setTemplates(scopedRows as ReportTemplateRecord[]);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (role === 'HOD') fetchTemplates();
  }, [role, fetchTemplates]);

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (uploading) return;
    if (!hodScope || hodScope.invalid || (!hodScope.branchName && !hodScope.isGroupHod)) {
      setError(hodScope?.error || 'Your HOD profile lacks a valid branch assignment.');
      return;
    }
    const targetBranch = resolveHodTargetBranch(hodScope, selectedBranchId);
    if (!targetBranch) {
      setError('Select one actual branch assigned to your DESH Group for this report format.');
      return;
    }
    if (!file || !name.trim()) {
      setError('Template name and file are required.');
      return;
    }

    const uploadCheck = await validateUploadFileAsync(file, {
      allowedExtensions: ['xlsx', 'csv', 'json'],
      maxSizeBytes: MAX_TEMPLATE_BYTES,
    });
    if (!uploadCheck.valid) {
      setError(uploadCheck.error || 'Supported template formats: .xlsx, .csv, .json');
      return;
    }

    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';

    setUploading(true);
    setError(null);
    setSuccess(null);

    try {
      let template_schema: any;

      if (ext === 'xlsx' || ext === 'csv') {
        const XLSX = await import('xlsx');
        const buffer = await file.arrayBuffer();
        const wb = XLSX.read(buffer, { type: 'array', sheetRows: 100 });
        const sheetName = wb.SheetNames[0];
        if (!sheetName) throw new Error('Template workbook has no sheets.');
        const aoa = XLSX.utils.sheet_to_json<any[]>(wb.Sheets[sheetName], { header: 1 });
        const nonEmptyRows = aoa.filter((r) => Array.isArray(r) && r.some((cell) => String(cell ?? '').trim() !== ''));
        if (nonEmptyRows.length === 0) throw new Error('Template sheet is empty.');

        // Use the last non-empty row with >1 cell (or first row) as column headers, preserving any title rows above it
        let headerIdx = 0;
        for (let i = 0; i < nonEmptyRows.length; i++) {
          if (nonEmptyRows[i].filter((c) => String(c ?? '').trim() !== '').length > 1) {
            headerIdx = i;
            break;
          }
        }
        const titleRows = nonEmptyRows.slice(0, headerIdx).map((r) => r.map((c) => String(c ?? '')));
        const columns = nonEmptyRows[headerIdx].map((c) => String(c ?? '').trim()).filter(Boolean);
        if (columns.length === 0) throw new Error('No column headers found in template.');

        template_schema = { type: 'tabular', titleRows, columns };
      } else if (ext === 'html') {
        const html = sanitizeReportHtmlTemplate(await file.text());
        template_schema = { type: 'html', html };
      } else {
        const jsonText = await file.text();
        const parsed = JSON.parse(jsonText);
        const fields = Array.isArray(parsed.fields)
          ? parsed.fields.map(String)
          : Array.isArray(parsed.columns)
            ? parsed.columns.map(String)
            : Object.keys(parsed);
        template_schema = { type: 'json', fields };
      }

      const basePayload = {
        name: name.trim(),
        report_category: category,
        file_name: file.name,
        file_type: ext,
        template_schema,
        branch: targetBranch.branch_name,
        created_by: user?.id ?? null,
      };
      const { error: insertErr } = await mutateWithOptionalScope(
        basePayload,
        { branchId: targetBranch.id, academicLevel: targetBranch.academic_level },
        async (finalPayload) => {
          const r = await supabase.from('report_templates').insert(finalPayload);
          if (r.error && isMissingColumnError(r.error)) {
            return await supabase.from('report_templates').insert({
              name: name.trim(),
              report_category: category,
              file_name: file.name,
              file_type: ext,
              template_schema,
              created_by: user?.id ?? null,
            });
          }
          return r;
        }
      );

      if (insertErr) throw insertErr;

      setSuccess('Report format template uploaded successfully.');
      setName('');
      setFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      await fetchTemplates();
    } catch (err: any) {
      setError(sanitizeErrorMessage(err, 'Failed to process template.'));
    } finally {
      setUploading(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    const { error: delErr } = await supabase.from('report_templates').delete().eq('id', deleteTarget.id);
    setDeleting(false);
    if (delErr) {
      setDeleteError(sanitizeErrorMessage(delErr, 'Failed to delete report template.'));
      return;
    }
    setDeleteTarget(null);
    setSuccess('Report template deleted.');
    fetchTemplates();
  };

  if (role !== 'HOD') return <p className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Report Format Management"
        subtitle="Upload report templates (.xlsx, .csv, .json)."
        badge={<span className="badge-amethyst tabular-nums">{templates.length} templates</span>}
        backTo="/hod"
        backLabel="Back to Dashboard"
      />

      {error && <p role="alert" className="alert-error">{error}</p>}
      {success && <p role="status" className="alert-success">{success}</p>}

      <form onSubmit={handleUpload} className="no-print card-fintech space-y-4">
        <h2 className="section-title">Upload New Report Format</h2>
        {hodScope?.isGroupHod && (
          <div className="max-w-sm">
            <LockedHodBranchField
              id="hod-rf-branch"
              scope={hodScope}
              label="Target DESH Branch *"
              selectedBranchId={selectedBranchId}
              onBranchChange={setSelectedBranchId}
              required
            />
          </div>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:items-end">
          <div>
            <label htmlFor="hod-rf-name" className="form-label">Template Name *</label>
            <input
              id="hod-rf-name"
              type="text"
              required
              placeholder="e.g. Monthly Attendance Sheet"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full"
            />
          </div>
          <div>
            <label htmlFor="hod-rf-cat" className="form-label">Report Category *</label>
            <select
              id="hod-rf-cat"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full"
            >
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="hod-rf-file" className="form-label">Template File *</label>
            <input
              ref={fileInputRef}
              id="hod-rf-file"
              type="file"
              required
              accept=".xlsx,.csv,.json"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="w-full"
            />
          </div>
        </div>
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={uploading}
            className="btn-fintech disabled:opacity-50"
          >
            {uploading ? 'Uploading Template...' : 'Upload Report Template'}
          </button>
        </div>
      </form>

      {loading ? (
        <LoadingSkeleton rows={4} />
      ) : templates.length === 0 ? (
        <EmptyState
          icon={FileSpreadsheet}
          title="No report templates yet"
          message="Upload an Excel, CSV, or JSON template above to generate formatted reports."
        />
      ) : (
        <div tabIndex={0} role="region" aria-label="Uploaded report formats" className="table-shell">
          <table className="min-w-[680px]">
            <caption className="sr-only">Uploaded report format templates</caption>
            <thead>
              <tr>
                <th scope="col">Template Name</th>
                <th scope="col">Category</th>
                <th scope="col">File</th>
                <th scope="col">Detected Structure</th>
                <th scope="col" className="no-print text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {templates.map((t) => (
                <tr key={t.id}>
                  <td className="font-semibold">{t.name}</td>
                  <td>
                    <span className="badge-amethyst">
                      {t.report_category}
                    </span>
                  </td>
                  <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">{t.file_name}</td>
                  <td className="text-xs text-[#475569] dark:text-[#B8C7E8]">
                    {t.template_schema.columns?.join(', ') ||
                      t.template_schema.fields?.join(', ') ||
                      t.template_schema.type}
                  </td>
                  <td className="no-print whitespace-nowrap text-right">
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteError(null);
                        setDeleteTarget(t);
                      }}
                      className="btn-inline-action text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                    >
                      Delete
                    </button>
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
        title="Delete Report Template"
        message={`Are you sure you want to delete report template "${deleteTarget?.name ?? ''}"?`}
        confirmLabel="Delete Template"
        variant="danger"
        loading={deleting}
        error={deleteError}
      />
    </div>
  );
};

export default HodReportFormatsPage;
