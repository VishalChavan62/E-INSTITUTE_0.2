import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, KeyRound, ShieldAlert } from 'lucide-react';
import ModalDialog from '../ui/ModalDialog';
import {
  downloadStudentCredentialsCsv,
  IssuedStudentCredential,
  reissueStudentCredential,
} from '../../lib/studentProvisioning';

export interface CredentialTargetStudent {
  id: string;
  roll_no: string;
  name: string;
  branch: string;
  class_name: string;
  year: string;
  semester: string;
  student_code?: string | null;
  credential_issued_at?: string | null;
}

interface StudentCredentialModalProps {
  student: CredentialTargetStudent | null;
  onClose: () => void;
  onIssued: () => void | Promise<void>;
}

const StudentCredentialModal: React.FC<StudentCredentialModalProps> = ({
  student,
  onClose,
  onIssued,
}) => {
  const [issuing, setIssuing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issuedCred, setIssuedCred] = useState<(IssuedStudentCredential & { recovery_version?: number }) | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setIssuing(false);
    setError(null);
    setIssuedCred(null);
    setCopied(false);
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, [student?.id]);

  const handleIssue = async () => {
    if (!student || issuing) return;
    setError(null);
    setIssuing(true);
    const res = await reissueStudentCredential(student.id);
    setIssuing(false);

    if (!res.ok || !res.credential) {
      setError(res.error || 'Unable to generate temporary student credential.');
      return;
    }

    setIssuedCred(res.credential);
    await onIssued();
  };

  const handleCopy = async () => {
    if (!issuedCred) return;
    const text = `Student ID: ${issuedCred.student_code}\nRoll No: ${issuedCred.roll_no}\nName: ${issuedCred.name}\nTemporary Password: ${issuedCred.temporary_password}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 2000);
      // Security hygiene: clear temporary student password from clipboard after 45s
      window.setTimeout(() => {
        if (navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText('').catch(() => { });
        }
      }, 45_000);
    } catch {
      // Clipboard blocked in restricted browser contexts
    }
  };

  const isReissue = Boolean(student?.student_code || student?.credential_issued_at);

  return (
    <ModalDialog
      open={Boolean(student)}
      onClose={onClose}
      title={isReissue ? 'Reissue Student Login Credential' : 'Issue Student Login Credential'}
      maxWidthClass="max-w-lg"
    >
      {student && (
        <div className="space-y-4 text-xs sm:text-sm">
          <div className="rounded-xl border border-[#CBD5E1] bg-[#FAF8FE] p-3.5 dark:border-[#3B82F6]/25 dark:bg-[#19122A]">
            <div className="font-bold text-[#0B122C] dark:text-[#F4F7FF]">{student.name}</div>
            <div className="mt-0.5 text-xs text-[#475569] dark:text-[#B8C7E8]">
              Roll {student.roll_no} · {student.branch} · {student.year} · Sem {student.semester} ({student.class_name})
              {student.student_code ? ` · Current ID: ${student.student_code}` : ''}
            </div>
          </div>

          {error && (
            <div role="alert" className="alert-error text-xs">
              {error}
            </div>
          )}

          {!issuedCred ? (
            <>
              <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/75 p-3 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <div>
                  {isReissue
                    ? 'Issuing a new temporary credential permanently invalidates the previous temporary password and recovery credential, resets the login password, and forces a personal password setup on next login.'
                    : 'Generates a Student ID and temporary password for student sign-in.'}
                </div>
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" onClick={onClose} disabled={issuing} className="btn-fintech-secondary text-xs">
                  Cancel
                </button>
                <button type="button" onClick={handleIssue} disabled={issuing} className="btn-fintech text-xs">
                  <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                  {issuing ? 'Generating Credential…' : isReissue ? 'Reissue Temporary Credential' : 'Generate Student Credential'}
                </button>
              </div>
            </>
          ) : (
            <div className="space-y-3">
              <div className="rounded-xl border border-emerald-300 bg-emerald-50/80 p-3.5 space-y-2 dark:border-emerald-500/30 dark:bg-emerald-950/30">
                <div className="text-xs font-bold text-emerald-900 dark:text-emerald-200">
                  One-Time Temporary Credential Issued
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-xs">
                  <div className="rounded-lg bg-white p-2.5 border border-emerald-200 dark:bg-[#160F24] dark:border-emerald-500/20">
                    <div className="text-[11px] text-[#64748B] dark:text-[#8294BC]">Student ID</div>
                    <div className="font-mono text-sm font-bold text-[#2563EB] dark:text-[#00E5FF] select-all">
                      {issuedCred.student_code}
                    </div>
                  </div>
                  <div className="rounded-lg bg-white p-2.5 border border-emerald-200 dark:bg-[#160F24] dark:border-emerald-500/20">
                    <div className="text-[11px] text-[#64748B] dark:text-[#8294BC]">Temporary Password</div>
                    <div className="font-mono text-sm font-bold text-emerald-700 dark:text-emerald-300 select-all">
                      {issuedCred.temporary_password}
                    </div>
                  </div>
                </div>
                <p className="text-[11px] text-emerald-800 dark:text-emerald-300">
                  Save or share these credentials now. They cannot be viewed again after closing this dialog.
                </p>
              </div>

              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" onClick={handleCopy} className="btn-fintech-secondary text-xs">
                  {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied ? 'Copied' : 'Copy Details'}
                </button>
                <button
                  type="button"
                  onClick={() => downloadStudentCredentialsCsv([issuedCred], `student_${issuedCred.student_code}`)}
                  className="btn-fintech-secondary text-xs"
                >
                  <Download className="h-3.5 w-3.5" /> Download CSV
                </button>
                <button type="button" onClick={onClose} className="btn-fintech text-xs">
                  Done
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </ModalDialog>
  );
};

export default StudentCredentialModal;
