// src/components/common/BranchSubjectSelect.tsx
import React, { useMemo } from 'react';
import {
  AcademicLevel,
  BranchRow,
  formatBranchLabel,
  getBranchesForLevel,
  normKey,
} from '../../lib/adminHelpers';
import { HodBranchScope, formatBranchOptionText, formatHodScopeLabel, getHodAllowedBranches } from '../../lib/hodHelpers';
import {
  isLegacySubjectOption,
  SubjectDropdownOption,
} from '../../lib/subjectHelpers';

interface CourseTypeSelectProps {
  id: string;
  value: '' | 'ALL' | AcademicLevel;
  onChange: (level: '' | 'ALL' | AcademicLevel) => void;
  mode?: 'form' | 'filter';
  required?: boolean;
  disabled?: boolean;
  className?: string;
}

export const CourseTypeSelect: React.FC<CourseTypeSelectProps> = ({
  id,
  value,
  onChange,
  mode = 'form',
  required = false,
  disabled = false,
  className = 'w-full',
}) => {
  return (
    <select
      id={id}
      value={value}
      onChange={(e) => onChange(e.target.value as '' | 'ALL' | AcademicLevel)}
      required={required}
      disabled={disabled}
      className={className}
    >
      {mode === 'filter' ? (
        <option value="ALL">All Course Types (Diploma + Degree)</option>
      ) : (
        <option value="">Select Course Type</option>
      )}
      <option value="DIPLOMA">Diploma (Polytechnic)</option>
      <option value="DEGREE">Degree (Engineering / UG)</option>
    </select>
  );
};

interface BranchSelectProps {
  id: string;
  value: string;
  onChange: (branchId: string, branchRow: BranchRow | null) => void;
  branches: BranchRow[];
  academicLevel: '' | 'ALL' | AcademicLevel;
  mode?: 'form' | 'filter';
  /** Return 'id' (branch UUID) or 'name' (branch_name) as <option value> */
  valueKey?: 'id' | 'name';
  includeInactive?: boolean;
  required?: boolean;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  /** Optional legacy value preserved if existing saved record doesn't match active catalog */
  legacyLabel?: string;
}

export const BranchSelect: React.FC<BranchSelectProps> = ({
  id,
  value,
  onChange,
  branches,
  academicLevel,
  mode = 'form',
  valueKey = 'id',
  includeInactive = false,
  required = false,
  disabled = false,
  placeholder,
  className = 'w-full',
  legacyLabel,
}) => {
  const levelBranches = useMemo(
    () => getBranchesForLevel(branches, academicLevel, { includeInactive }),
    [branches, academicLevel, includeInactive]
  );

  // Deduplicate by branch_name ONLY when mode==='filter' AND academicLevel==='ALL' AND valueKey==='name'
  const options = useMemo(() => {
    if (valueKey === 'name' && (academicLevel === 'ALL' || !academicLevel)) {
      const seen = new Set<string>();
      return levelBranches.filter((b) => {
        const k = normKey(b.branch_name);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    }
    return levelBranches;
  }, [levelBranches, valueKey, academicLevel]);

  const hasLegacyValue = useMemo(() => {
    if (!value) return false;
    return !options.some((b) => (valueKey === 'id' ? b.id === value : normKey(b.branch_name) === normKey(value)));
  }, [value, options, valueKey]);

  const emptyMsg =
    mode === 'filter'
      ? placeholder ?? 'All Branches'
      : !academicLevel
        ? placeholder ?? 'Select Course Type first'
        : options.length === 0
          ? `No active ${academicLevel === 'DIPLOMA' ? 'Diploma' : 'Degree'} branches`
          : placeholder ?? `Select ${academicLevel === 'DIPLOMA' ? 'Diploma' : 'Degree'} Branch`;

  return (
    <select
      id={id}
      value={value}
      onChange={(e) => {
        const val = e.target.value;
        const matched =
          options.find((b) => (valueKey === 'id' ? b.id === val : normKey(b.branch_name) === normKey(val))) ??
          null;
        onChange(val, matched);
      }}
      required={required}
      disabled={disabled || (mode === 'form' && !academicLevel && !hasLegacyValue)}
      className={className}
    >
      <option value="">{emptyMsg}</option>
      {hasLegacyValue && (
        <option value={value}>
          {legacyLabel ? `${legacyLabel} (Archived)` : `${value} (Archived)`}
        </option>
      )}
      {options.map((b) => (
        <option key={b.id} value={valueKey === 'id' ? b.id : b.branch_name}>
          {formatBranchLabel(b, academicLevel === 'ALL' && valueKey === 'id')}
          {b.status === 'INACTIVE' ? ' [Inactive]' : ''}
        </option>
      ))}
    </select>
  );
};

interface LockedHodBranchFieldProps {
  id: string;
  scope: HodBranchScope;
  label?: string;
  selectedBranchId?: string;
  onBranchChange?: (branchId: string) => void;
  includeAllOption?: boolean;
  allOptionLabel?: string;
  required?: boolean;
}

export const LockedHodBranchField: React.FC<LockedHodBranchFieldProps> = ({
  id,
  scope,
  label = 'Assigned Course & Branch',
  selectedBranchId,
  onBranchChange,
  includeAllOption = false,
  allOptionLabel,
  required = false,
}) => {
  if (scope.isGroupHod && !scope.invalid && onBranchChange) {
    const allowed = getHodAllowedBranches(scope);
    const diploma = allowed.filter((b) => b.academic_level === 'DIPLOMA');
    const degree = allowed.filter((b) => b.academic_level === 'DEGREE');
    return (
      <div>
        <label htmlFor={id} className="form-label">{label}</label>
        <select
          id={id}
          value={selectedBranchId ?? ''}
          required={required}
          onChange={(e) => onBranchChange(e.target.value)}
          className="w-full"
        >
          {includeAllOption ? (
            <option value="">{allOptionLabel ?? `All ${scope.groupCode || 'Assigned'} Branches (${allowed.length})`}</option>
          ) : (
            <option value="">Select Actual Branch</option>
          )}
          {diploma.length > 0 && (
            <optgroup label="Diploma Branches">
              {diploma.map((b) => (
                <option key={b.id} value={b.id}>{formatBranchOptionText(b)}</option>
              ))}
            </optgroup>
          )}
          {degree.length > 0 && (
            <optgroup label="Degree Branches">
              {degree.map((b) => (
                <option key={b.id} value={b.id}>{formatBranchOptionText(b)}</option>
              ))}
            </optgroup>
          )}
        </select>
      </div>
    );
  }

  const display = scope.invalid
    ? scope.error || 'Branch not assigned'
    : formatHodScopeLabel(scope);

  return (
    <div>
      <label htmlFor={id} className="form-label">{label}</label>
      <select
        id={id}
        value={scope.branchName ?? ''}
        disabled
        aria-readonly="true"
        onChange={() => { }}
        className={`w-full opacity-85 cursor-not-allowed ${scope.invalid
          ? 'border-rose-400 bg-rose-50/70 text-rose-700 dark:border-rose-500/40 dark:bg-rose-950/30 dark:text-rose-200'
          : 'bg-[#EFF6FF]/60 font-semibold text-[#1D4ED8] dark:bg-[#172554] dark:text-[#00E5FF]'
          }`}
      >
        <option value={scope.branchName ?? ''}>{display}</option>
      </select>
    </div>
  );
};

export const SubjectMasterMigrationNotice: React.FC<{ show: boolean }> = ({ show }) => {
  if (!show) return null;
  return (
    <div role="status" className="alert-warn">
      <strong>Subject Setup Incomplete:</strong> Subject configuration is pending. Contact your system administrator.
    </div>
  );
};

interface LockedHodCourseFieldProps {
  id: string;
  scope: HodBranchScope;
  label?: string;
  overrideLevel?: 'DIPLOMA' | 'DEGREE' | null;
}

export const LockedHodCourseField: React.FC<LockedHodCourseFieldProps> = ({
  id,
  scope,
  label = 'Course Type *',
  overrideLevel,
}) => {
  const effectiveLevel = overrideLevel ?? scope.academicLevel;
  const display = scope.invalid
    ? 'Not assigned'
    : effectiveLevel === 'DIPLOMA'
      ? 'Diploma (Polytechnic)'
      : effectiveLevel === 'DEGREE'
        ? 'Degree (Engineering / UG)'
        : scope.isGroupHod
          ? 'Select branch to auto-set'
          : 'Not assigned';

  return (
    <div>
      <label htmlFor={id} className="form-label">{label}</label>
      <select
        id={id}
        value={effectiveLevel ?? ''}
        disabled
        aria-readonly="true"
        onChange={() => { }}
        className={`w-full opacity-85 cursor-not-allowed ${scope.invalid
          ? 'border-rose-400 bg-rose-50/70 text-rose-700 dark:border-rose-500/40 dark:bg-rose-950/30 dark:text-rose-200'
          : 'bg-[#EFF6FF]/60 font-semibold text-[#1D4ED8] dark:bg-[#172554] dark:text-[#00E5FF]'
          }`}
      >
        <option value={effectiveLevel ?? ''}>{display}</option>
      </select>
    </div>
  );
};

interface SubjectSelectProps {
  id: string;
  value: string;
  onChange: (value: string, option: SubjectDropdownOption | null) => void;
  options: SubjectDropdownOption[];
  valueKey?: 'id' | 'name';
  required?: boolean;
  disabled?: boolean;
  mode?: 'form' | 'filter';
  emptyMessage?: string;
  placeholder?: string;
  legacyLabel?: string;
  className?: string;
}

/**
 * Database-driven subject dropdown with explicit empty-state feedback and
 * automatic backward-compatible preservation when editing legacy records.
 */
export const SubjectSelect: React.FC<SubjectSelectProps> = ({
  id,
  value,
  onChange,
  options,
  valueKey = 'name',
  required = false,
  disabled = false,
  mode = 'form',
  emptyMessage = 'No subjects available for this selection',
  placeholder,
  legacyLabel,
  className = 'w-full',
}) => {
  const legacySelected = isLegacySubjectOption(value, options, valueKey);
  const noMatches = options.length === 0;

  return (
    <div>
      <select
        id={id}
        value={value}
        onChange={(e) => {
          const val = e.target.value;
          const match =
            options.find((o) =>
              valueKey === 'id' ? (o.subject_id ?? o.key) === val : normKey(o.subject_name) === normKey(val)
            ) ?? null;
          onChange(val, match);
        }}
        required={required}
        disabled={disabled || (noMatches && !legacySelected && mode === 'form')}
        className={className}
      >
        <option value="">
          {mode === 'filter'
            ? placeholder ?? 'All Subjects'
            : noMatches
              ? emptyMessage
              : placeholder ?? 'Select Subject'}
        </option>
        {legacySelected && (
          <option value={value}>
            {legacyLabel ? `${legacyLabel} (Saved)` : `${value} (Saved)`}
          </option>
        )}
        {options.map((opt) => {
          const optionVal = valueKey === 'id' ? (opt.subject_id ?? opt.key) : opt.subject_name;
          return (
            <option key={`${opt.key}-${opt.subject_name}`} value={optionVal}>
              {opt.label}
            </option>
          );
        })}
      </select>
      {noMatches && !disabled && mode === 'form' && (
        <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
          {emptyMessage}
        </p>
      )}
    </div>
  );
};
