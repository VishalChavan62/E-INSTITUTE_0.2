// src/pages/lab/LabReportsPage.tsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BarChart3 } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { AcademicLevel, fetchBranchesSafe, resolveRecordBranch } from '../../lib/adminHelpers';
import { generateReportFromTemplate, ReportTemplateRecord } from '../../lib/reportGenerator';
import { sanitizeErrorMessage } from '../../lib/security';
import PdfPrintButtons from '../../components/common/PdfPrintButtons';
import PageHeader from '../../components/ui/PageHeader';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';
import { AcademicYearSelect, SemesterMigrationNotice, SemesterSelect } from '../../components/common/SemesterSelect';
import {
  fetchSemestersSafe,
  formatSemesterLabel,
  isSemesterCompatibleWithYear,
  matchesSemesterFilter,
  resolveSemesterAfterCourseChange,
  resolveSemesterAfterYearChange,
  resolveYearAfterCourseChange,
  SemesterRow,
} from '../../lib/semesterHelpers';

type LabReportMode = 'DAY_WISE' | 'WEEK_WISE' | 'SEMESTER_WISE' | 'LAB_WISE';

const pad2 = (n: number) => String(n).padStart(2, '0');
const toLocalIsoDate = (d: Date) =>
  `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

const getWeekBounds = (dateStr: string) => {
  const d = new Date(`${dateStr}T00:00:00`);
  const day = d.getDay();
  const diffToMon = day === 0 ? -6 : 1 - day;
  const start = new Date(d);
  start.setDate(d.getDate() + diffToMon);
  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  return {
    start: toLocalIsoDate(start),
    end: toLocalIsoDate(end),
  };
};

interface LabReportLabOption {
  id: string;
  name: string;
  resolvedLevel?: AcademicLevel | null;
}

const LabReportsPage: React.FC = () => {
  const { role, user } = React.useContext(AuthContext);
  const [logs, setLogs] = useState<any[]>([]);
  const [labs, setLabs] = useState<LabReportLabOption[]>([]);
  const [templates, setTemplates] = useState<ReportTemplateRecord[]>([]);
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semMigrationPending, setSemMigrationPending] = useState(false);
  const [mode, setMode] = useState<LabReportMode>('DAY_WISE');
  const [selectedLabId, setSelectedLabId] = useState('');
  const [selectedDate, setSelectedDate] = useState('');
  const [selectedYear, setSelectedYear] = useState('');
  const [selectedSemester, setSelectedSemester] = useState('');
  const [selectedTemplateId, setSelectedTemplateId] = useState('');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!user?.id) return;
    setLoading(true);
    setError(null);

    const [allocRes, tplRes, semRes, branchRes] = await Promise.all([
      supabase
        .from('lab_assistant_allocations')
        .select('lab:lab_id(id,name,department,branch_id,academic_level)')
        .eq('lab_assistant_id', user.id),
      supabase
        .from('report_templates')
        .select('id,name,report_category,file_name,file_type,template_schema')
        .order('created_at', { ascending: false }),
      fetchSemestersSafe(),
      fetchBranchesSafe(),
    ]);

    const assignedLabIds = (allocRes.data ?? []).map((a: any) => a.lab?.id).filter(Boolean);
    const logRes =
      !allocRes.error && assignedLabIds.length > 0
        ? await supabase
          .from('lab_status_logs')
          .select('id,lab_id,working_systems,non_working_systems,internet_status,system_info,system_features,live_status,semester,status_date,updated_at,lab:lab_id(name)')
          .in('lab_id', assignedLabIds)
          .order('status_date', { ascending: false })
          .order('updated_at', { ascending: false })
        : { data: [], error: null };

    if (allocRes.error || logRes.error || tplRes.error || semRes.error) {
      setError(semRes.error || sanitizeErrorMessage(allocRes.error || logRes.error || tplRes.error, 'Failed to load lab reports.'));
    } else {
      const branchRows = branchRes.data;
      setLabs(
        (allocRes.data ?? [])
          .map((a: any) => a.lab)
          .filter(Boolean)
          .map((lab: any) => {
            const matched = resolveRecordBranch(
              { branch_id: lab.branch_id ?? null, academic_level: lab.academic_level ?? null, branchName: lab.department ?? null },
              branchRows
            );
            const rawLvl = typeof lab.academic_level === 'string' ? lab.academic_level.trim().toUpperCase() : '';
            const resolvedLevel: AcademicLevel | null =
              matched?.academic_level ?? (rawLvl === 'DIPLOMA' || rawLvl === 'DEGREE' ? rawLvl : null);
            return { id: lab.id, name: lab.name, resolvedLevel };
          })
      );
      setLogs(logRes.data ?? []);
      setTemplates((tplRes.data as ReportTemplateRecord[]) ?? []);
      setSemesters(semRes.data);
      setSemMigrationPending(semRes.migrationPending);
    }
    setLoading(false);
  }, [user?.id]);

  useEffect(() => {
    if (role === 'LAB_ASSISTANT') loadData();
  }, [role, loadData]);

  const selectedLabLevel = useMemo<AcademicLevel | null>(() => {
    if (selectedLabId) {
      return labs.find((l) => l.id === selectedLabId)?.resolvedLevel ?? null;
    }
    const levels = Array.from(new Set(labs.map((l) => l.resolvedLevel).filter(Boolean))) as AcademicLevel[];
    return levels.length === 1 ? levels[0] : null;
  }, [labs, selectedLabId]);

  // Auto-select matching HOD template when mode or loaded templates change
  useEffect(() => {
    const match = templates.find((t) => t.report_category === mode);
    if (match) {
      setSelectedTemplateId(match.id);
    } else if (templates.length > 0) {
      setSelectedTemplateId((prev) =>
        templates.some((t) => t.id === prev) ? prev : templates[0].id
      );
    }
  }, [mode, templates]);

  const weekBounds = useMemo(
    () => (mode === 'WEEK_WISE' && selectedDate ? getWeekBounds(selectedDate) : null),
    [mode, selectedDate]
  );

  const filteredLogs = useMemo(() => {
    return logs.filter((l) => {
      if (selectedLabId && l.lab_id !== selectedLabId) return false;
      if (selectedDate) {
        if (mode === 'WEEK_WISE' && weekBounds) {
          if (l.status_date < weekBounds.start || l.status_date > weekBounds.end) return false;
        } else if (l.status_date !== selectedDate) {
          return false;
        }
      }
      if (selectedYear && !isSemesterCompatibleWithYear(l.semester, selectedYear, semesters, selectedLabLevel)) return false;
      if (selectedSemester && !matchesSemesterFilter(l.semester, selectedSemester)) return false;
      return true;
    });
  }, [logs, selectedLabId, selectedDate, selectedYear, selectedSemester, mode, weekBounds, semesters]);

  const handleGenerate = () => {
    setError(null);
    const tpl = templates.find((t) => t.id === selectedTemplateId);
    if (!tpl) {
      setError('No HOD-uploaded report format is available. Please ask HOD to upload a report template in Report Format Management.');
      return;
    }

    const payload = filteredLogs.map((l) => {
      const d = new Date(`${l.status_date}T00:00:00Z`);
      const dayNum = d.getUTCDay() || 7;
      d.setUTCDate(d.getUTCDate() + 4 - dayNum);
      const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
      const isoWeek = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
      return {
        lab_name: l.lab?.name ?? '',
        status_date: l.status_date,
        week: `${d.getUTCFullYear()}-W${String(isoWeek).padStart(2, '0')}`,
        semester: formatSemesterLabel(l.semester, semesters, 'short'),
        live_status: l.live_status,
        working_systems: l.working_systems,
        non_working_systems: l.non_working_systems,
        internet_status: l.internet_status,
        system_info: l.system_info ?? '',
        system_features: l.system_features ?? '',
        updated_at: new Date(l.updated_at).toLocaleString(),
      };
    });

    void generateReportFromTemplate(tpl, payload, {
      academicLevel: selectedLabLevel ?? 'ALL',
      department: labs.find((l) => l.id === selectedLabId)?.name ?? 'All Labs',
      academicYear: selectedYear || null,
      semester: selectedSemester || null,
    }).catch((err) => setError(sanitizeErrorMessage(err, 'Failed to generate lab report.')));
  };

  const hasFilters = Boolean(selectedLabId || selectedDate || selectedYear || selectedSemester);

  if (role !== 'LAB_ASSISTANT') return <p className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Lab Reports"
        subtitle="Filter lab logs and export reports using HOD templates."
        backTo="/lab-assistant"
        backLabel="Back to Dashboard"
        actions={
          <PdfPrintButtons
            title={`Lab Report (${mode})`}
            academicLevel={selectedLabLevel}
            academicYear={selectedYear || null}
            semester={selectedSemester || null}
            periodLabel={
              mode === 'WEEK_WISE' && weekBounds
                ? `${weekBounds.start} to ${weekBounds.end}`
                : selectedDate || mode
            }
            subtitle={
              [
                selectedLabId ? `Lab: ${labs.find((l) => l.id === selectedLabId)?.name ?? ''}` : 'All Assigned Labs',
                weekBounds ? `Week: ${weekBounds.start} to ${weekBounds.end}` : selectedDate ? `Date: ${selectedDate}` : '',
              ]
                .filter(Boolean)
                .join(' | ')
            }
            columns={['Lab', 'Date', 'Semester', 'Live Status', 'Working', 'Non-Working', 'Internet']}
            rows={filteredLogs.map((l) => [
              l.lab?.name ?? '-',
              l.status_date,
              formatSemesterLabel(l.semester, semesters, 'short') || '-',
              l.live_status,
              l.working_systems,
              l.non_working_systems,
              l.internet_status,
            ])}
            filename={`lab_report_${mode.toLowerCase()}`}
          />
        }
      />

      <SemesterMigrationNotice show={semMigrationPending} />
      {error && <p role="alert" className="alert-error">{error}</p>}

      <div className="no-print card-fintech space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-[#64748B] dark:text-[#B8C7E8]">
            Showing <strong className="text-[#0B122C] dark:text-[#F4F7FF]">{filteredLogs.length}</strong> of {logs.length} log entries
            {weekBounds && ` · Week ${weekBounds.start} to ${weekBounds.end}`}
          </span>
          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setSelectedLabId('');
                setSelectedDate('');
                setSelectedYear('');
                setSelectedSemester('');
              }}
              className="btn-inline-action text-xs"
            >
              Clear Filters
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          <div>
            <label htmlFor="lab-rep-mode" className="form-label">Report Mode</label>
            <select
              id="lab-rep-mode"
              value={mode}
              onChange={(e) => setMode(e.target.value as LabReportMode)}
              className="w-full"
            >
              <option value="DAY_WISE">Day-wise Report</option>
              <option value="WEEK_WISE">Week-wise Report</option>
              <option value="SEMESTER_WISE">Semester-wise Report</option>
              <option value="LAB_WISE">Lab-wise Report</option>
            </select>
          </div>

          <div>
            <label htmlFor="lab-rep-lab" className="form-label">Assigned Lab</label>
            <select
              id="lab-rep-lab"
              value={selectedLabId}
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedLabId(nextId);
                const nextLvl = nextId
                  ? labs.find((l) => l.id === nextId)?.resolvedLevel ?? null
                  : selectedLabLevel;
                setSelectedYear((prev) => resolveYearAfterCourseChange(prev, nextLvl, 'filter'));
                setSelectedSemester((prev) => resolveSemesterAfterCourseChange(prev, nextLvl, semesters, 'filter'));
              }}
              className="w-full"
            >
              <option value="">All Assigned Labs</option>
              {labs.map((l) => (
                <option key={l.id} value={l.id}>{l.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="lab-rep-date" className="form-label">
              {mode === 'WEEK_WISE' ? 'Any Date in Week' : 'Filter Date'}
            </label>
            <input
              id="lab-rep-date"
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="w-full"
            />
          </div>

          <div>
            <label htmlFor="lab-rep-year" className="form-label">Filter Academic Year</label>
            <AcademicYearSelect
              id="lab-rep-year"
              mode="filter"
              value={selectedYear}
              onChange={(nextYear) => {
                setSelectedYear(nextYear);
                setSelectedSemester((prev) =>
                  resolveSemesterAfterYearChange(prev, nextYear, semesters, 'filter', selectedLabLevel)
                );
              }}
              semesters={semesters}
              academicLevel={selectedLabLevel}
            />
          </div>

          <div>
            <label htmlFor="lab-rep-sem" className="form-label">Filter Semester</label>
            <SemesterSelect
              id="lab-rep-sem"
              mode="filter"
              value={selectedSemester}
              onChange={setSelectedSemester}
              semesters={semesters}
              academicYear={selectedYear}
              academicLevel={selectedLabLevel}
              existingValues={logs
                .filter((l) => !selectedYear || isSemesterCompatibleWithYear(l.semester, selectedYear, semesters, selectedLabLevel))
                .map((l) => l.semester)}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-end gap-3 border-t border-[#CBD5E1] dark:border-[#1E3A8A] pt-3">
          <div className="min-w-[220px] flex-1">
            <label htmlFor="lab-rep-tpl" className="form-label">HOD Report Format</label>
            <select
              id="lab-rep-tpl"
              value={selectedTemplateId}
              onChange={(e) => setSelectedTemplateId(e.target.value)}
              className="w-full"
            >
              <option value="">Select HOD-Uploaded Report Format</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>{`${t.name} (${t.report_category} - .${t.file_type})`}</option>
              ))}
            </select>
          </div>
          <button
            type="button"
            disabled={!selectedTemplateId || filteredLogs.length === 0}
            onClick={handleGenerate}
            className="btn-fintech text-xs sm:text-sm disabled:opacity-50"
          >
            Generate &amp; Download Lab Report
          </button>
        </div>
      </div>

      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : filteredLogs.length === 0 ? (
        <EmptyState
          icon={BarChart3}
          title="No lab status logs found"
          message="No lab status records match the selected filters."
        />
      ) : (
        <div className="table-shell" role="region" aria-label="Filtered lab status report" tabIndex={0}>
          <table className="min-w-[680px]">
            <caption className="sr-only">Filtered lab status report</caption>
            <thead>
              <tr>
                <th scope="col">Lab</th>
                <th scope="col">Date</th>
                <th scope="col">Semester</th>
                <th scope="col">Live Status</th>
                <th scope="col">Working / Non-Working</th>
                <th scope="col">Internet</th>
              </tr>
            </thead>
            <tbody>
              {filteredLogs.map((l) => (
                <tr key={l.id}>
                  <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">{l.lab?.name ?? '-'}</td>
                  <td className="text-[#475569] dark:text-[#B8C7E8] tabular-nums">{l.status_date}</td>
                  <td className="text-[#475569] dark:text-[#B8C7E8]">{formatSemesterLabel(l.semester, semesters, 'full')}</td>
                  <td>
                    <span className={
                      l.live_status === 'AVAILABLE' || l.live_status === 'OPERATIONAL'
                        ? 'badge-green'
                        : l.live_status === 'OCCUPIED' || l.live_status === 'MAINTENANCE'
                          ? 'badge-amber'
                          : 'badge-rose'
                    }>
                      {l.live_status}
                    </span>
                  </td>
                  <td className="font-semibold text-[#0B122C] dark:text-[#F4F7FF] tabular-nums">{`${l.working_systems} / ${l.non_working_systems}`}</td>
                  <td className="text-[#475569] dark:text-[#B8C7E8]">{l.internet_status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export default LabReportsPage;
