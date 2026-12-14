// src/components/ProtectedRoute.tsx
import React, { useContext, useEffect, useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { AuthContext, Role } from '../context/AuthContext';
import { ShieldAlert, WifiOff } from 'lucide-react';
import BrandLogo from './common/BrandLogo';

interface ProtectedRouteProps {
  children: React.ReactNode;
  allowedRoles?: Role[];
}

const ROLE_DASHBOARDS: Record<Role, string> = {
  ADMIN: '/admin',
  HOD: '/hod',
  FACULTY: '/faculty',
  STUDENT: '/student',
  LAB_ASSISTANT: '/lab-assistant',
  ACTIVITY_COORDINATOR: '/activity-coordinator',
  TIME_TABLE_COORDINATOR: '/timetable-coordinator',
  PARENT: '/dashboard',
};

export const ProtectedRoute: React.FC<ProtectedRouteProps> = ({ children, allowedRoles }) => {
  const { session, role, mustChangePassword, loading, refreshAccessState } = useContext(AuthContext);
  const location = useLocation();
  const [isOffline, setIsOffline] = useState<boolean>(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );

  useEffect(() => {
    const handleOnline = () => {
      setIsOffline(false);
      if (session && !role) void refreshAccessState();
    };
    const handleOffline = () => setIsOffline(true);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [session, role, refreshAccessState]);

  if (loading) {
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center space-y-3" role="status">
        <BrandLogo size="md" />
        <div className="h-8 w-8 animate-spin rounded-full border-[3px] border-[#2563EB] border-t-transparent dark:border-[#00E5FF] dark:border-t-transparent" />
        <p className="text-sm font-medium text-[#475569] dark:text-[#B8C7E8]">
          Verifying security credentials &amp; institutional role…
        </p>
      </div>
    );
  }

  if (!session) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (!role && isOffline) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center p-4">
        <div className="card-fintech max-w-md w-full text-center space-y-4 p-8">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-950/40 dark:text-rose-300">
            <WifiOff className="h-6 w-6" aria-hidden="true" />
          </div>
          <h1 className="text-xl font-bold text-[#0B122C] dark:text-[#F4F7FF]">You Are Offline</h1>
          <p className="text-sm text-[#475569] dark:text-[#B8C7E8]">
            An active internet connection is required to verify your institutional session and load live workspace records.
          </p>
          <button
            type="button"
            onClick={() => void refreshAccessState()}
            className="btn-fintech text-sm"
          >
            Retry Connection
          </button>
        </div>
      </div>
    );
  }

  if (!role) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center p-4">
        <div className="card-fintech max-w-md w-full text-center space-y-4 p-8">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/30 dark:bg-amber-950/40 dark:text-amber-300">
            <ShieldAlert className="h-6 w-6" aria-hidden="true" />
          </div>
          <h1 className="text-xl font-bold text-[#0B122C] dark:text-[#F4F7FF]">Role Verification Pending</h1>
          <p className="text-sm text-[#475569] dark:text-[#B8C7E8]">
            Your login identity is verified, but no institutional role is assigned to your profile yet. Please contact your institution administrator.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="btn-fintech text-sm"
          >
            Check Again
          </button>
        </div>
      </div>
    );
  }

  if (mustChangePassword && location.pathname !== '/change-password') {
    return <Navigate to="/change-password" replace />;
  }

  if (allowedRoles && allowedRoles.length > 0 && !allowedRoles.includes(role)) {
    const fallbackPath = ROLE_DASHBOARDS[role] || '/dashboard';
    return <Navigate to={fallbackPath} replace />;
  }

  return <>{children}</>;
};

export default ProtectedRoute;
