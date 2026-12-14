// src/pages/PrivacyPolicyPage.tsx
import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Lock, MapPin, Upload } from 'lucide-react';
import { AuthContext } from '../context/AuthContext';
import BrandLogo from '../components/common/BrandLogo';

const PrivacyPolicyPage: React.FC = () => {
  const { session } = React.useContext(AuthContext);

  return (
    <div className="mx-auto max-w-3xl space-y-6 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <BrandLogo size="md" />
          <div>
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#0B132B] dark:text-[#F4F7FF]">
              Privacy &amp; Data Safety Policy
            </h1>
            <p className="text-xs sm:text-sm text-[#3E4C6E] dark:text-[#B8C7E8]">
              E&#8209;Institute Campus Management System
            </p>
          </div>
        </div>
        <Link to={session ? '/dashboard' : '/login'} className="btn-fintech-secondary text-xs sm:text-sm">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>{session ? 'Back to Portal' : 'Back to Sign In'}</span>
        </Link>
      </div>

      <section className="card-fintech space-y-5 text-sm leading-relaxed text-[#0B132B] dark:text-[#F4F7FF]">
        <div>
          <h2 className="section-title mb-1.5">1. Institutional Scope &amp; Account Provisioning</h2>
          <p className="text-[#3E4C6E] dark:text-[#B8C7E8]">
            E&#8209;Institute is an institutional Academic ERP used by authorized administrators, department heads (HODs),
            faculty, lab assistants, coordinators, and enrolled students. Accounts are provisioned exclusively by the
            institution rather than open public registration.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="rounded-xl border border-[#D4E0F4] bg-[#F2F6FC] p-4 dark:border-[#3B82F6]/20 dark:bg-[#111B40]/85">
            <Lock className="mb-2 h-5 w-5 text-[#2563EB] dark:text-[#00E5FF]" aria-hidden="true" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-[#0B132B] dark:text-[#F4F7FF]">
              Authentication
            </h3>
            <p className="mt-1 text-xs text-[#3E4C6E] dark:text-[#B8C7E8]">
              Stores academic identity, institutional email or Student ID, role scope, and encrypted/salted authentication hashes. No plaintext passwords are persisted.
            </p>
          </div>

          <div className="rounded-xl border border-[#D4E0F4] bg-[#F2F6FC] p-4 dark:border-[#3B82F6]/20 dark:bg-[#111B40]/85">
            <MapPin className="mb-2 h-5 w-5 text-[#DB2777] dark:text-[#FF70B8]" aria-hidden="true" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-[#0B132B] dark:text-[#F4F7FF]">
              Foreground Location Only
            </h3>
            <p className="mt-1 text-xs text-[#3E4C6E] dark:text-[#B8C7E8]">
              GPS coordinates are checked solely while marking campus-geofenced lecture or practical sessions when triggered by the user. Background tracking is never used.
            </p>
          </div>

          <div className="rounded-xl border border-[#D4E0F4] bg-[#F2F6FC] p-4 dark:border-[#3B82F6]/20 dark:bg-[#111B40]/85">
            <Upload className="mb-2 h-5 w-5 text-[#7C3AED] dark:text-[#C4B5FD]" aria-hidden="true" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-[#0B132B] dark:text-[#F4F7FF]">
              Academic Uploads
            </h3>
            <p className="mt-1 text-xs text-[#3E4C6E] dark:text-[#B8C7E8]">
              Documents, lab practicals, course materials, and campus activity photos uploaded by authorized users are stored in private access-controlled storage buckets.
            </p>
          </div>
        </div>

        <div>
          <h2 className="section-title mb-1.5">2. Security Controls &amp; Third-Party Sharing</h2>
          <p className="text-[#3E4C6E] dark:text-[#B8C7E8]">
            All institutional queries use HTTPS TLS transport encryption and PostgreSQL Row-Level Security (RLS) to
            isolate Course Type, Branch, and User Role permissions. Data is never sold or shared with third-party
            advertising networks.
          </p>
        </div>

        <div>
          <h2 className="section-title mb-1.5">3. Data Correction &amp; Account Removal</h2>
          <p className="text-[#3E4C6E] dark:text-[#B8C7E8]">
            Students and faculty may request profile corrections, credential reissuance, or account deactivation directly
            through their Department HOD or Campus System Administrator. Institutional attendance and grade archives are
            retained per academic regulatory requirements.
          </p>
        </div>
      </section>
    </div>
  );
};

export default PrivacyPolicyPage;
