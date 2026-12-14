// src/pages/Home.tsx
import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, BarChart3, Calendar, ShieldCheck, Users } from 'lucide-react';
import BrandLogo from '../components/common/BrandLogo';

const Home: React.FC = () => {
  return (
    <div className="flex min-h-[calc(100dvh-9rem)] items-center justify-center px-2 py-8 sm:px-4">
      <div className="card-fintech relative overflow-hidden w-full max-w-3xl p-6 sm:p-10 text-center">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[3px] bg-gradient-to-r from-[#2979FF] via-[#00E5FF] to-[#FF2E93]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 left-1/2 h-48 w-[min(24rem,90vw)] -translate-x-1/2 rounded-full bg-[#2979FF]/15 blur-3xl dark:bg-[#00E5FF]/15"
        />

        <div className="relative z-10">
          <BrandLogo size="xl" highRes className="mx-auto mb-5" />

          <div className="mb-4 inline-flex items-center gap-1.5 rounded-full border border-[#93C5FD] bg-[#EFF6FF] px-3.5 py-1 text-xs font-semibold text-[#1D4ED8] dark:border-[#00E5FF]/35 dark:bg-[#00E5FF]/15 dark:text-[#00E5FF]">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
            <span>Institutional Academic Operations Platform</span>
          </div>

          <h1 className="mb-3 text-2xl font-extrabold tracking-tight text-[#0B132B] sm:text-4xl dark:text-[#F4F7FF]">
            Welcome to E&#8209;Institute
          </h1>

          <p className="mx-auto mb-7 max-w-xl text-sm leading-relaxed text-[#3E4C6E] sm:text-base dark:text-[#B8C7E8]">
            Unified institutional operations for administrators, department heads, faculty, laboratories,
            timetables, campus events, and students.
          </p>

          <div className="mb-8 grid grid-cols-1 gap-3 text-left sm:grid-cols-3">
            {[
              { icon: Users, label: 'Role-Based Portals', desc: 'Isolated branch & course workflows', accent: 'text-[#2563EB] dark:text-[#00E5FF]' },
              { icon: Calendar, label: 'Live Attendance & Labs', desc: 'Real-time timetable & practical logs', accent: 'text-[#DB2777] dark:text-[#FF70B8]' },
              { icon: BarChart3, label: 'Academic Analytics', desc: 'Diploma & Degree reports on demand', accent: 'text-[#7C3AED] dark:text-[#C4B5FD]' },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.label}
                  className="rounded-xl border border-[#D4E0F4] bg-[#F2F6FC] p-3.5 dark:border-[#3B82F6]/20 dark:bg-[#111B40]/80"
                >
                  <Icon className={`mb-2 h-4 w-4 ${item.accent}`} aria-hidden="true" />
                  <div className="text-xs font-bold text-[#0B132B] dark:text-[#F4F7FF]">{item.label}</div>
                  <div className="mt-0.5 text-[11px] text-[#3E4C6E] dark:text-[#B8C7E8]">{item.desc}</div>
                </div>
              );
            })}
          </div>

          <div className="flex flex-col items-center gap-3">
            <Link to="/login" className="btn-fintech px-7 py-3 text-sm sm:text-base">
              <span>Sign In to Portal</span>
              <ArrowRight className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
            </Link>
            <Link
              to="/privacy"
              className="inline-flex min-h-[44px] items-center px-3 text-xs font-semibold text-[#3E4C6E] hover:text-[#2563EB] hover:underline dark:text-[#B8C7E8] dark:hover:text-[#00E5FF]"
            >
              Privacy &amp; Data Safety Policy
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Home;
