// src/pages/hod/HodFacultyReportsPage.tsx
import React, { useCallback, useEffect, useState } from 'react';
import { FileSpreadsheet, Users } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { generateReportFromTemplate, ReportTemplateRecord } from '../../lib/reportGenerator';
import PdfPrintButtons from '../../components/common/PdfPrintButtons';
import {
  fetchHodBranchFaculty,
  formatHodScopeLabel,
  getCurrentHodScope,
  HodBranchScope,
  matchesHodRecordScope,
  mutateWithOptionalScope,
  resolveHodTargetBranch,
} from '../../lib/hodHelpers';
import { fetchBranchesSafe } from '../../lib/adminHelpers';
import { LockedHodBranchField } from '../../components/common/BranchSubjectSelect';
import { sanitizeErrorMessage } from '../../lib/security';
import { fetchAllPages } from '../../lib/adminHelpers';
import PageHeader from '../../components/ui/PageHeader';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';

const HodFacultyReportsPage: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  const [hodScope, setHodScope] = useState<HodBranchScope | null>(null);
  const [selectedBranchId, setSelectedBranchId] = useState('');
  const [facultyList, setFacultyList] = useState<any[]>([]);
  const [defaulters, setDefaulters] = useState<any[]>([]);
  const [templates, setTemplates] = useState<ReportTemplateRecord[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [reportMode, setReportMode] = useState<'FACULTY_LIST' | 'FACULTY_DEFAULTER'>('FACULTY_LIST');
  const [defaulterForm, setDefaulterForm] = useState({ faculty_id: '', reason: '', period_type: 'Week' });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<any | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);

    const bRes = await fetchBranchesSafe();
    const branches = bRes.data;
    const scope = await getCurrentHodScope(branches);
    setHodScope(scope);

    if (scope.invalid || !scope.branchName) {
      setError(scope.error || 'Your HOD account has no valid branch assignment.');
      setFacultyList([]);
      setDefaulters([]);
      setLoading(false);
      return;
    }

    const [branchFacRes, defRes, tplRes] = await Promise.all([
      fetchHodBranchFaculty(scope, branches),
      fetchAllPages<any>((from, to) =>
        supabase
          .from('faculty_defaulters')
          .select('id,reason,report_date,period_type,branch,branch_id,academic_level,faculty:faculty_id(id,name,email,department,branch_id,academic_level)')
          .order('report_date', { ascending: false })
          .order('id')
          .range(from, to)
      ),
      supabase
        .from('report_templates')
        .select('id,name,report_category,file_name,file_type,template_schema,branch,branch_id,academic_level')
        .in('report_category', ['FACULTY_LIST', 'FACULTY_DEFAULTER', 'WEEK_WISE', 'MONTH_WISE', 'SEMESTER_WISE']),
    ]);

    if (branchFacRes.error || defRes.error || tplRes.error) {
      setError(branchFacRes.error || sanitizeErrorMessage(defRes.error || tplRes.error, 'Failed to load faculty reports.'));
    } else {
      const scopedFac = branchFacRes.faculty;
      const deptFacIds = new Set(scopedFac.map((f) => f.id));
      const scopedDef = (defRes.data ?? []).filter((d: any) => {
        if (d.branch || d.branch_id) {
          return matchesHodRecordScope(d, scope, branches);
        }
        return Boolean(
          d.faculty && (deptFacIds.has(d.faculty.id) || matchesHodRecordScope(d.faculty, scope, branches))
        );
      });
      setFacultyList(scopedFac);
      setDefaulters(scopedDef);
      const list = ((tplRes.data as any[]) ?? []).filter((tpl) => {
        if (!tpl.branch && !tpl.branch_id && !tpl.academic_level) return true;
        return matchesHodRecordScope(tpl, scope, branches);
      }) as ReportTemplateRecord[];
      setTemplates(list);
      if (list.length > 0) {
        setSelectedTemplateId((prev) => prev || list[0].id);
      }
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (role === 'HOD') loadData();
  }, [role, loadData]);

  const handleAddDefaulter = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    if (!hodScope || hodScope.invalid || (!hodScope.branchName && !hodScope.isGroupHod)) {
      setError(hodScope?.error || 'Your HOD account has no valid branch assignment.');
      return;
    }
    if (!defaulterForm.faculty_id || !defaulterForm.reason.trim()) {
      setError('Faculty and defaulter reason are required.');
      return;
    }
    const targetFac = facultyList.find((f) => f.id === defaulterForm.faculty_id);
    const resolvedTarget = resolveHodTargetBranch(
      hodScope,
      selectedBranchId || targetFac?.branch_id || undefined
    );
    if (!resolvedTarget) {
      setError('Select an actual DESH branch for this defaulter entry.');
      return;
    }
    setSaving(true);
    const { error: err } = await mutateWithOptionalScope(
      {
        ...defaulterForm,
        reason: defaulterForm.reason.trim(),
        branch: resolvedTarget.branch_name,
      },
      { branchId: resolvedTarget.id, academicLevel: resolvedTarget.academic_level },
      async (payload) => await supabase.from('faculty_defaulters').insert(payload)
    );
    setSaving(false);
    if (err) {
      setError(sanitizeErrorMessage(err, 'Failed to add faculty defaulter.'));
      return;
    }
    setSuccess('Faculty defaulter entry recorded.');
    setDefaulterForm({ faculty_id: '', reason: '', period_type: 'Week' });
    loadData();
  };

  const confirmDeleteDefaulter = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    const { error: err } = await supabase.from('faculty_defaulters').delete().eq('id', deleteTarget.id);
    setDeleting(false);
    if (err) {
      setDeleteError(sanitizeErrorMessage(err, 'Failed to remove defaulter entry.'));
      return;
    }
    setDeleteTarget(null);
    setSuccess('Defaulter entry removed.');
    loadData();
  };

  const handleGenerate = () => {
    setError(null);
    const tpl = templates.find((t) => t.id === selectedTemplateId);
    if (!tpl) {
      setError('Please upload and select a report format template in Report Format Management first.');
      return;
    }
    const rows =
      reportMode === 'FACULTY_LIST'
        ? facultyList.map((f) => ({
          name: f.name,
          email: f.email,
          department: f.department ?? '',
        }))
        : defaulters.map((d) => ({
          name: d.faculty?.name ?? '',
          email: d.faculty?.email ?? '',
          department: d.faculty?.department ?? '',
          reason: d.reason,
          period_type: d.period_type,
          report_date: d.report_date,
        }));
    const reportTarget = hodScope?.isGroupHod && selectedBranchId
      ? resolveHodTargetBranch(hodScope, selectedBranchId)
      : null;
    void generateReportFromTemplate(tpl, rows, {
      academicLevel: reportTarget?.academic_level ?? hodScope?.academicLevel ?? 'ALL',
      department: reportTarget?.branch_name ?? hodScope?.branchName ?? null,
    }).catch((err) => setError(sanitizeErrorMessage(err, 'Failed to generate faculty report.')));
  };

  if (role !== 'HOD') return <p className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Faculty Reports"
        backTo="/hod"
        backLabel="Back to Dashboard"
        actions={
          <PdfPrintButtons
            academicLevel={
              (hodScope?.isGroupHod && selectedBranchId
                ? resolveHodTargetBranch(hodScope, selectedBranchId)?.academic_level
                : hodScope?.academicLevel) ?? null
            }
            department={
              (hodScope?.isGroupHod && selectedBranchId
                ? resolveHodTargetBranch(hodScope, selectedBranchId)?.branch_name
                : hodScope?.branchName) ?? null
            }
            title={reportMode === 'FACULTY_LIST' ? 'HOD Faculty List Report' : 'HOD Faculty Defaulter Report'}
            columns={
              reportMode === 'FACULTY_LIST'
                ? ['Name', 'Email', 'Department']
                : ['Faculty', 'Reason', 'Period', 'Date']
            }
            rows={
              reportMode === 'FACULTY_LIST'
                ? facultyList.map((f) => [f.name, f.email, f.department ?? '-'])
                : defaulters.map((d) => [
                  d.faculty?.name ?? '-',
                  d.reason,
                  d.period_type,
                  d.report_date,
                ])
            }
            filename={reportMode === 'FACULTY_LIST' ? 'hod_faculty_list_report' : 'hod_faculty_defaulter_report'}
          />
        }
      />

      {error && <p role="alert" className="alert-error">{error}</p>}
      {success && <p role="status" className="alert-success">{success}</p>}

      <div className="no-print card-fintech grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 sm:items-end">
          <div>
            <label htmlFor="hod-fr-mode" className="form-label">Report Type</label>
            <select
              id="hod-fr-mode"
              value={reportMode}
              onChange={(e) => setReportMode(e.target.value as any)}
              className="w-full"
            >
              <option value="FACULTY_LIST">Faculty List Report</option>
              <option value="FACULTY_DEFAULTER">Faculty Defaulter Report</option>
            </select>
          </div>
          <div>
            <label htmlFor="hod-fr-tpl" className="form-label">Report Format Template</label>
            <select
              id="hod-fr-tpl"
              value={selectedTemplateId}
              onChange={(e) => setSelectedTemplateId(e.target.value)}
              className="w-full"
            >
              <option value="">Select Uploaded Report Format</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>{`${t.name} (${t.report_category} - .${t.file_type})`}</option>
              ))}
            </select>
          </div>
          <div>
            <button
              type="button"
              disabled={!selectedTemplateId}
              onClick={handleGenerate}
              className="btn-fintech w-full sm:col-span-2 lg:col-span-1 disabled:opacity-50"
            >
              Generate &amp; Download Report
            </button>
          </div>
        </div>

        {/* Add Faculty Defaulter */}
        <form onSubmit={handleAddDefaulter} className="no-print card-fintech space-y-4">
          <h2 className="section-title">Record Faculty Defaulter Entry</h2>
          {hodScope?.isGroupHod && (
            <div className="max-w-sm">
              <LockedHodBranchField
                id="hod-fr-branch"
                scope={hodScope}
                label="Actual DESH Branch *"
                selectedBranchId={selectedBranchId}
                onBranchChange={setSelectedBranchId}
                required
              />
            </div>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4 sm:items-end">
              <div>
                <label htmlFor="hod-fr-fac" className="form-label">Faculty Member *</label>
                <select
                  id="hod-fr-fac"
                  required
                  value={defaulterForm.faculty_id}
                  onChange={(e) => setDefaulterForm({ ...defaulterForm, faculty_id: e.target.value })}
                  className="w-full"
                >
                  <option value="">Select Faculty</option>
                  {facultyList.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="hod-fr-reason" className="form-label">Defaulter Reason *</label>
                <input
                  id="hod-fr-reason"
                  required
                  placeholder="Reason or observation"
                  value={defaulterForm.reason}
                  onChange={(e) => setDefaulterForm({ ...defaulterForm, reason: e.target.value })}
                  className="w-full"
                />
              </div>
              <div>
                <label htmlFor="hod-fr-period" className="form-label">Period Type</label>
                <select
                  id="hod-fr-period"
                  value={defaulterForm.period_type}
                  onChange={(e) => setDefaulterForm({ ...defaulterForm, period_type: e.target.value })}
                  className="w-full"
                >
                  <option value="Week">Week</option>
                  <option value="Month">Month</option>
                  <option value="Semester">Semester</option>
                </select>
              </div>
              <div>
                <button type="submit" disabled={saving} className="btn-fintech w-full disabled:opacity-50">
                  {saving ? 'Saving...' : 'Add Faculty Defaulter'}
                </button>
              </div>
            </div>
        </form>

        {loading ? (
          <LoadingSkeleton rows={5} />
        ) : (
          <div className="space-y-6">
            <div className={reportMode !== 'FACULTY_LIST' ? 'no-print' : undefined}>
              <h2 className="section-title mb-2.5">Faculty List ({facultyList.length})</h2>
              {facultyList.length === 0 ? (
                <EmptyState
                  icon={Users}
                  title="No faculty records"
                  message="No faculty records found for this department."
                  compact
                />
              ) : (
                <div tabIndex={0} role="region" aria-label="Faculty list" className="table-shell">
                  <table className="min-w-[540px]">
                    <caption className="sr-only">Department faculty list</caption>
                    <thead>
                      <tr>
                        <th scope="col">Name</th>
                        <th scope="col">Email</th>
                        <th scope="col">Department</th>
                      </tr>
                    </thead>
                    <tbody>
                      {facultyList.map((f) => (
                        <tr key={f.id}>
                          <td className="font-semibold">{f.name}</td>
                          <td className="text-[#2563EB] dark:text-[#00E5FF]">{f.email}</td>
                          <td className="text-[#475569] dark:text-[#B8C7E8]">{f.department ?? '-'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className={reportMode !== 'FACULTY_DEFAULTER' ? 'no-print' : undefined}>
              <h2 className="section-title mb-2.5">Faculty Defaulter List ({defaulters.length})</h2>
              {defaulters.length === 0 ? (
                <EmptyState
                  icon={FileSpreadsheet}
                  title="No faculty defaulters recorded"
                  message="No faculty defaulter entries have been logged."
                  compact
                />
              ) : (
                <div tabIndex={0} role="region" aria-label="Faculty defaulter list" className="table-shell">
                  <table className="min-w-[640px]">
                    <caption className="sr-only">Faculty defaulter records</caption>
                    <thead>
                      <tr>
                        <th scope="col">Faculty</th>
                        <th scope="col">Reason</th>
                        <th scope="col">Period</th>
                        <th scope="col">Date</th>
                        <th scope="col" className="no-print text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {defaulters.map((d) => (
                        <tr key={d.id}>
                          <td className="font-semibold">{d.faculty?.name ?? '-'}</td>
                          <td className="text-[#475569] dark:text-[#B8C7E8]">{d.reason}</td>
                          <td>
                            <span className="badge-amber">
                              {d.period_type}
                            </span>
                          </td>
                          <td className="text-[#475569] dark:text-[#B8C7E8] tabular-nums">{d.report_date}</td>
                          <td className="no-print whitespace-nowrap text-right">
                            <button
                              type="button"
                              onClick={() => {
                                setDeleteError(null);
                                setDeleteTarget(d);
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
            </div>
          </div>
        )}

        <ConfirmDialog
          open={!!deleteTarget}
          onClose={() => {
            setDeleteTarget(null);
            setDeleteError(null);
          }}
          onConfirm={confirmDeleteDefaulter}
          title="Remove Defaulter Entry"
          message={`Are you sure you want to remove the defaulter entry for "${deleteTarget?.faculty?.name ?? 'this faculty'}"?`}
          confirmLabel="Remove Entry"
          variant="danger"
          loading={deleting}
          error={deleteError}
        />
      </div>
      );
};

      export default HodFacultyReportsPage;
