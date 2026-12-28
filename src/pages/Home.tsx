// src/pages/Home.tsx
import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import BrandLogo from '../components/common/BrandLogo';

const Home: React.FC = () => {
  return (
    <div className="flex min-h-[calc(100dvh-9rem)] items-center justify-center px-2 py-8 sm:px-4">
      <div className="card-fintech relative overflow-hidden w-full max-w-xl p-6 sm:p-10 text-center">
        <div className="relative z-10">
          <BrandLogo size="xl" highRes priority className="mx-auto mb-5" />

          <h1 className="mb-3 text-2xl font-extrabold tracking-tight text-[#0B132B] sm:text-3xl dark:text-[#F4F7FF]">
            Welcome to E&#8209;Institute
          </h1>

          <p className="mx-auto mb-7 max-w-md text-sm leading-relaxed text-[#3E4C6E] sm:text-base dark:text-[#B8C7E8]">
            Academic ERP for attendance, timetables, labs, and records.
          </p>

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
