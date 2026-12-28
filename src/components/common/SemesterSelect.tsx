// src/components/common/SemesterSelect.tsx
import React, { useMemo } from 'react';
import {
  buildAcademicYearOptions,
  buildSemesterFilterOptions,
  CourseFilterLevel,
  getSemestersForAcademicYear,
  normalizeAcademicYear,
  normalizeSemesterValue,
  SemesterRow,
} from '../../lib/semesterHelpers';

interface AcademicYearSelectProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  semesters: SemesterRow[];
  academicLevel?: CourseFilterLevel;
  mode?: 'form' | 'filter';
  required?: boolean;
  disabled?: boolean;
  placeholder?: string;
  existingValues?: Array<string | null | undefined>;
  firstYearOnly?: boolean;
  className?: string;
  ariaLabel?: string;
}

export const AcademicYearSelect: React.FC<AcademicYearSelectProps> = ({
  id,
  value,
  onChange,
  semesters,
  academicLevel,
  mode = 'form',
  required = false,
  disabled = false,
  placeholder,
  existingValues = [],
  firstYearOnly = false,
  className = 'w-full',
  ariaLabel,
}) => {
  const normalizedValue = useMemo(() => {
    if (!value) return '';
    return normalizeAcademicYear(value) ?? value.trim();
  }, [value]);

  const options = useMemo(() => {
    const base = buildAcademicYearOptions(semesters, existingValues, mode, academicLevel);
    return firstYearOnly ? base.filter((o) => o.value === 'FY') : base;
  }, [semesters, existingValues, mode, academicLevel, firstYearOnly]);

  const hasLegacySelected = useMemo(() => {
    if (mode !== 'form' || !normalizedValue) return false;
    return !options.some((o) => o.value === normalizedValue);
  }, [mode, normalizedValue, options]);

  const defaultPlaceholder =
    placeholder ?? (mode === 'filter' ? 'All Academic Years' : 'Select Academic Year');

  return (
    <select
      id={id}
      aria-label={ariaLabel}
      required={required}
      disabled={disabled}
      value={normalizedValue}
      onChange={(e) => onChange(e.target.value)}
      className={className}
    >
      <option value="">{defaultPlaceholder}</option>
      {hasLegacySelected && (
        <option value={normalizedValue} disabled>
          {academicLevel === 'DIPLOMA' && normalizedValue === 'Final Year'
            ? `${value} (Degree only — select FY, SY, or TY)`
            : `${value} (Invalid — select a valid Academic Year)`}
        </option>
      )}
      {options.map((opt) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </select>
  );
};

interface SemesterSelectProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  semesters: SemesterRow[];
  academicYear?: string;
  academicLevel?: CourseFilterLevel;
  mode?: 'form' | 'filter';
  required?: boolean;
  disabled?: boolean;
  placeholder?: string;
  existingValues?: Array<string | null | undefined>;
  maxSemester?: number;
  className?: string;
  ariaLabel?: string;
}

export const SemesterSelect: React.FC<SemesterSelectProps> = ({
  id,
  value,
  onChange,
  semesters,
  academicYear,
  academicLevel,
  mode = 'form',
  required = false,
  disabled = false,
  placeholder,
  existingValues = [],
  maxSemester,
  className = 'w-full',
  ariaLabel,
}) => {
  const normalizedValue = useMemo(() => {
    if (!value) return '';
    return normalizeSemesterValue(value) ?? value.trim();
  }, [value]);

  const options = useMemo(() => {
    const raw =
      mode === 'filter'
        ? buildSemesterFilterOptions(semesters, existingValues, academicYear, academicLevel)
        : getSemestersForAcademicYear(semesters, academicYear, academicLevel).map((s) => ({
            value: s.semester_code,
            label: s.display_name,
          }));
    if (maxSemester && maxSemester > 0) {
      return raw.filter((opt) => {
        const norm = normalizeSemesterValue(opt.value) ?? opt.value;
        const n = Number.parseInt(norm, 10);
        return Number.isFinite(n) && n >= 1 && n <= maxSemester;
      });
    }
    return raw;
  }, [mode, semesters, existingValues, academicYear, academicLevel, maxSemester]);

  const hasLegacySelected = useMemo(() => {
    if (mode !== 'form' || !normalizedValue) return false;
    return !options.some((o) => o.value === normalizedValue);
  }, [mode, normalizedValue, options]);

  const defaultPlaceholder =
    placeholder ?? (mode === 'filter' ? 'All Semesters' : 'Select Semester');

  return (
    <select
      id={id}
      aria-label={ariaLabel}
      required={required}
      disabled={disabled}
      value={normalizedValue}
      onChange={(e) => onChange(e.target.value)}
      className={className}
    >
      <option value="">{defaultPlaceholder}</option>
      {hasLegacySelected && (
        <option value={normalizedValue} disabled>
          {academicYear
            ? `${value} (Incompatible — select a mapped semester)`
            : academicLevel === 'DIPLOMA'
              ? `${value} (Select Semester 1 to 6)`
              : academicLevel === 'DEGREE'
                ? `${value} (Select Semester 1 to 8)`
                : `${value} (Invalid — select a valid semester)`}
        </option>
      )}
      {options.map((opt) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </select>
  );
};

export const SemesterMigrationNotice: React.FC<{
  show: boolean;
  courseMigrationPending?: boolean;
}> = ({ show, courseMigrationPending = false }) => {
  if (!show && !courseMigrationPending) return null;
  if (show) {
    return (
      <div role="alert" className="no-print alert-warn text-xs sm:text-sm">
        <strong>Semester Setup Incomplete:</strong> Semester records are not configured yet. Contact your system administrator.
      </div>
    );
  }
  return (
    <div role="status" className="no-print alert-warn text-xs sm:text-sm">
      <strong>Degree Final-Year Semesters Unavailable:</strong> Semesters 7 &amp; 8 (Final Year) are not configured yet. Contact your system administrator.
    </div>
  );
};
