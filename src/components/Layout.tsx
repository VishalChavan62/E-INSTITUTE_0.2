// src/components/Layout.tsx
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useDebouncedValue } from '../lib/useDebouncedValue';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  BookOpen,
  Building2,
  Calendar,
  CalendarClock,
  CheckSquare,
  ChevronDown,
  ClipboardCheck,
  FileCog,
  FileQuestion,
  FileSpreadsheet,
  FileText,
  FlaskConical,
  FolderOpen,
  GitBranch,
  GraduationCap,
  KeyRound,
  LayoutDashboard,
  LogOut,
  MapPin,
  Megaphone,
  Menu,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  PlusCircle,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  UserCog,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import { ThemeContext } from '../components/ThemeProvider';
import { AuthContext, Role } from '../context/AuthContext';
import BrandLogo from './common/BrandLogo';
import NotificationBell from './common/NotificationBell';

interface NavSubItem {
  label: string;
  path: string;
  icon: LucideIcon;
}

interface NavItem {
  label: string;
  path: string;
  icon: LucideIcon;
  section?: string;
  matchPrefix?: string;
  children?: NavSubItem[];
}

const ROLE_NAV: Record<Role, NavItem[]> = {
  ADMIN: [
    { label: 'Dashboard Overview', path: '/admin', icon: LayoutDashboard, section: 'Overview' },
    { label: 'Branch Management', path: '/admin/branches', matchPrefix: '/admin/branches', icon: GitBranch, section: 'Branches & People' },
    { label: 'HOD Management', path: '/admin/hods', matchPrefix: '/admin/hods', icon: UserCog, section: 'Branches & People' },
    { label: 'Faculty Overview', path: '/admin/faculty', matchPrefix: '/admin/faculty', icon: GraduationCap, section: 'Branches & People' },
    { label: 'Student Overview', path: '/admin/students', matchPrefix: '/admin/students', icon: Users, section: 'Branches & People' },
    { label: 'Academic Sessions', path: '/admin/sessions', matchPrefix: '/admin/sessions', icon: CalendarClock, section: 'Academics & Reports' },
    { label: 'Master Timetable', path: '/admin/master-timetable', matchPrefix: '/admin/master-timetable', icon: Calendar, section: 'Academics & Reports' },
    { label: 'Institute Reports', path: '/admin/reports', matchPrefix: '/admin/reports', icon: BarChart3, section: 'Academics & Reports' },
    { label: 'User Accounts', path: '/admin/users', matchPrefix: '/admin/users', icon: Users, section: 'Infrastructure & System' },
    { label: 'Classrooms', path: '/admin/classrooms', matchPrefix: '/admin/classrooms', icon: Building2, section: 'Infrastructure & System' },
    { label: 'Laboratories', path: '/admin/labs', matchPrefix: '/admin/labs', icon: FlaskConical, section: 'Infrastructure & System' },
    { label: 'Campus Settings', path: '/admin/campus-settings', icon: MapPin, section: 'Infrastructure & System' },
  ],
  HOD: [
    { label: 'Dashboard Overview', path: '/hod', icon: LayoutDashboard, section: 'Overview' },
    { label: 'Classrooms', path: '/hod/classrooms', icon: Building2, section: 'Academic Setup' },
    { label: 'Laboratories', path: '/hod/labs', icon: FlaskConical, section: 'Academic Setup' },
    { label: 'Subject Management', path: '/hod/subjects', icon: BookOpen, section: 'Academic Setup' },
    { label: 'Allocations & Tasks', path: '/hod/allocations', icon: SlidersHorizontal, section: 'Academic Setup' },
    { label: 'Class Timetable', path: '/hod/timetable', icon: Calendar, section: 'Academic Setup' },
    { label: 'Master Timetable', path: '/hod/master-timetable', icon: CalendarClock, section: 'Academic Setup' },
    { label: 'Faculty Adjustments', path: '/hod/adjustments', icon: UserCog, section: 'Academic Setup' },
    { label: 'Correction Approvals', path: '/hod/attendance-corrections', icon: ClipboardCheck, section: 'Operations & People' },
    { label: 'Practical Attendance', path: '/hod/practicals', icon: CheckSquare, section: 'Operations & People' },
    { label: 'Event Management', path: '/hod/events', icon: Activity, section: 'Operations & People' },
    { label: 'Student Directory', path: '/hod/students', icon: Users, section: 'Operations & People' },
    { label: 'Faculty & Staff', path: '/hod/faculty', matchPrefix: '/hod/faculty', icon: GraduationCap, section: 'Operations & People' },
    {
      label: 'Department Reports',
      path: '/hod/reports',
      icon: BarChart3,
      section: 'Analytics & Templates',
      children: [
        { label: 'Student Reports', path: '/hod/reports/students', icon: FileSpreadsheet },
        { label: 'Faculty Reports', path: '/hod/reports/faculty', icon: FileText },
        { label: 'Report Formats', path: '/hod/report-formats', icon: FileCog },
      ],
    },
  ],
  FACULTY: [
    { label: 'Dashboard', path: '/faculty', icon: LayoutDashboard, section: 'Overview' },
    { label: 'Theory Attendance', path: '/faculty/attendance', icon: CheckSquare, section: 'Teaching' },
    { label: 'Practical Management', path: '/faculty/practicals', icon: FlaskConical, section: 'Teaching' },
    { label: 'Assignments', path: '/faculty/assignments', icon: FileText, section: 'Resources' },
    { label: 'Question Bank', path: '/faculty/question-bank', icon: FileQuestion, section: 'Resources' },
    { label: 'Notes', path: '/faculty/notes', icon: BookOpen, section: 'Resources' },
    { label: 'Course Files', path: '/faculty/course-files', icon: FolderOpen, section: 'Resources' },
    { label: 'Announcements', path: '/faculty/announcements', icon: Megaphone, section: 'Mentoring' },
    { label: 'Defaulters', path: '/faculty/defaulters', icon: AlertTriangle, section: 'Mentoring' },
  ],
  STUDENT: [
    { label: 'Dashboard', path: '/student', icon: LayoutDashboard, section: 'Overview' },
    { label: 'Practicals', path: '/student/practicals', icon: FlaskConical, section: 'Academics' },
    { label: 'Assignments & Notes', path: '/student/assignments', icon: BookOpen, section: 'Academics' },
    { label: 'Question Bank', path: '/student/question-bank', icon: FileQuestion, section: 'Academics' },
    { label: 'Events & Feedback', path: '/student/events', icon: Activity, section: 'Campus' },
  ],
  LAB_ASSISTANT: [
    { label: 'Dashboard', path: '/lab-assistant', icon: LayoutDashboard, section: 'Overview' },
    { label: 'Lab Systems / PC Management', path: '/lab-assistant/systems', icon: Monitor, section: 'Operations' },
    { label: 'Live Lab Status', path: '/lab-assistant/status', icon: FlaskConical, section: 'Operations' },
    { label: 'Lab Reports', path: '/lab-assistant/reports', icon: BarChart3, section: 'Operations' },
  ],
  ACTIVITY_COORDINATOR: [
    { label: 'Dashboard', path: '/activity-coordinator', icon: LayoutDashboard, section: 'Overview' },
    { label: 'Add Activity / Event', path: '/activity-coordinator/add', icon: PlusCircle, section: 'Events' },
    { label: 'Activity List & Reports', path: '/activity-coordinator/activities', icon: Activity, section: 'Events' },
  ],
  TIME_TABLE_COORDINATOR: [
    { label: 'Dashboard', path: '/timetable-coordinator', icon: LayoutDashboard, section: 'Overview' },
    { label: 'Manage Timetable', path: '/timetable-coordinator/manage', icon: Calendar, section: 'Scheduling' },
    { label: 'Faculty Adjustments', path: '/timetable-coordinator/adjustments', icon: UserCog, section: 'Scheduling' },
    { label: 'Timetable Views', path: '/timetable-coordinator/views', icon: SlidersHorizontal, section: 'Scheduling' },
  ],
  PARENT: [{ label: 'Dashboard', path: '/dashboard', icon: LayoutDashboard }],
};

const ROLE_LABELS: Record<Role, string> = {
  ADMIN: 'Administrator',
  HOD: 'Head of Department',
  FACULTY: 'Faculty',
  LAB_ASSISTANT: 'Lab Assistant',
  STUDENT: 'Student',
  ACTIVITY_COORDINATOR: 'Activity Coordinator',
  TIME_TABLE_COORDINATOR: 'Timetable Coordinator',
  PARENT: 'Parent',
};

const STATIC_TITLES: Record<string, string> = {
  '/': 'Welcome',
  '/login': 'Sign In',
  '/privacy': 'Privacy & Data Policy',
  '/change-password': 'Set Password',
  '/dashboard': 'Portal',
};

interface MobileTabItem {
  label: string;
  path: string;
  matchPrefix?: string;
  icon: LucideIcon;
}

const MOBILE_TABS: Partial<Record<Role, MobileTabItem[]>> = {
  ADMIN: [
    { label: 'Home', path: '/admin', icon: LayoutDashboard },
    { label: 'Branches', path: '/admin/branches', matchPrefix: '/admin/branches', icon: GitBranch },
    { label: 'Users', path: '/admin/users', matchPrefix: '/admin/users', icon: Users },
    { label: 'Reports', path: '/admin/reports', matchPrefix: '/admin/reports', icon: BarChart3 },
  ],
  HOD: [
    { label: 'Home', path: '/hod', icon: LayoutDashboard },
    { label: 'Students', path: '/hod/students', icon: Users },
    { label: 'Subjects', path: '/hod/subjects', icon: BookOpen },
    { label: 'Timetable', path: '/hod/timetable', icon: Calendar },
  ],
  FACULTY: [
    { label: 'Home', path: '/faculty', icon: LayoutDashboard },
    { label: 'Attendance', path: '/faculty/attendance', icon: CheckSquare },
    { label: 'Practicals', path: '/faculty/practicals', icon: FlaskConical },
    { label: 'Tasks', path: '/faculty/assignments', icon: FileText },
  ],
  STUDENT: [
    { label: 'Home', path: '/student', icon: LayoutDashboard },
    { label: 'Practicals', path: '/student/practicals', icon: FlaskConical },
    { label: 'Work', path: '/student/assignments', icon: BookOpen },
    { label: 'Events', path: '/student/events', icon: Activity },
  ],
  LAB_ASSISTANT: [
    { label: 'Home', path: '/lab-assistant', icon: LayoutDashboard },
    { label: 'Lab Systems', path: '/lab-assistant/systems', icon: Monitor },
    { label: 'Lab Status', path: '/lab-assistant/status', icon: FlaskConical },
    { label: 'Reports', path: '/lab-assistant/reports', icon: BarChart3 },
  ],
  ACTIVITY_COORDINATOR: [
    { label: 'Home', path: '/activity-coordinator', icon: LayoutDashboard },
    { label: 'Add Event', path: '/activity-coordinator/add', icon: PlusCircle },
    { label: 'Events', path: '/activity-coordinator/activities', icon: Activity },
  ],
  TIME_TABLE_COORDINATOR: [
    { label: 'Home', path: '/timetable-coordinator', icon: LayoutDashboard },
    { label: 'Manage', path: '/timetable-coordinator/manage', icon: Calendar },
    { label: 'Adjust', path: '/timetable-coordinator/adjustments', icon: UserCog },
    { label: 'Views', path: '/timetable-coordinator/views', icon: SlidersHorizontal },
  ],
};

const Layout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { theme, toggleTheme } = React.useContext(ThemeContext);
  const { session, role, user, signOutSecurely } = React.useContext(AuthContext);
  const navigate = useNavigate();
  const location = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem('sidebar_collapsed') === '1';
    } catch {
      return false;
    }
  });
  const [quickQuery, setQuickQuery] = useState('');
  const debouncedQuickQuery = useDebouncedValue(quickQuery, 180);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : true
  );
  const asideRef = useRef<HTMLElement | null>(null);
  const submenuBaseId = useId();

  const toggleSidebarCollapsed = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('sidebar_collapsed', next ? '1' : '0');
      } catch {
        // Non-blocking storage guard
      }
      return next;
    });
  };

  const navItems = useMemo(() => (role ? ROLE_NAV[role] ?? [] : []), [role]);
  const quickNavResults = useMemo(() => {
    const q = debouncedQuickQuery.trim().toLowerCase();
    if (!q) return [];
    const out: { label: string; path: string; section?: string }[] = [];
    for (const item of navItems) {
      if (item.children && item.children.length > 0) {
        for (const sub of item.children) {
          if (`${item.label} ${sub.label}`.toLowerCase().includes(q)) {
            out.push({ label: sub.label, path: sub.path, section: item.label });
          }
        }
      } else if (item.label.toLowerCase().includes(q)) {
        out.push({ label: item.label, path: item.path, section: item.section });
      }
    }
    return out;
  }, [navItems, debouncedQuickQuery]);
  const mobileTabs = useMemo(() => (role && role !== 'PARENT' ? MOBILE_TABS[role] ?? [] : []), [role]);
  const showSidebar = Boolean(session && navItems.length > 0);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    const el = asideRef.current;
    if (!el) return;
    // Prevent hidden off-canvas sidebar controls from stealing keyboard/screen-reader focus on mobile
    (el as HTMLElement & { inert: boolean }).inert = !sidebarOpen && !isDesktop;
  }, [sidebarOpen, isDesktop, showSidebar]);

  // Sync descriptive document <title> across SPA navigation (WCAG 2.4.2)
  useEffect(() => {
    let matchedLabel = STATIC_TITLES[location.pathname];
    if (!matchedLabel) {
      for (const item of navItems) {
        if (item.children) {
          const child = item.children.find(
            (c) => location.pathname === c.path || location.pathname.startsWith(`${c.path}/`)
          );
          if (child) {
            matchedLabel = child.label;
            break;
          }
        }
        if (
          location.pathname === item.path ||
          (item.matchPrefix && location.pathname.startsWith(item.matchPrefix))
        ) {
          matchedLabel = item.label;
          break;
        }
      }
    }
    document.title = matchedLabel ? `${matchedLabel} | E-Institute` : 'E-Institute';
  }, [location.pathname, navItems]);

  // Auto-expand submenu if an active child route is visited, and close mobile drawer on route change
  useEffect(() => {
    setSidebarOpen(false);
    navItems.forEach((item) => {
      if (item.children?.some((c) => location.pathname === c.path || location.pathname.startsWith(`${c.path}/`))) {
        setOpenGroups((prev) => ({ ...prev, [item.label]: true }));
      }
    });
  }, [location.pathname, navItems]);

  useEffect(() => {
    if (!sidebarOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSidebarOpen(false);
    };
    const onBackClose = () => setSidebarOpen(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('popstate', onBackClose);
    window.addEventListener('e-institute:hardware-back', onBackClose as EventListener);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('popstate', onBackClose);
      window.removeEventListener('e-institute:hardware-back', onBackClose as EventListener);
    };
  }, [sidebarOpen]);

  const handleLogout = async () => {
    await signOutSecurely();
    setSidebarOpen(false);
    navigate('/login');
  };

  return (
    <div className="flex min-h-[100dvh] flex-col overflow-x-clip">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      {/* Top Navigation */}
      <header className="print:hidden sticky top-0 z-30 flex min-h-[4rem] items-center justify-between border-b border-[#CBD5E1] bg-white/95 px-3 pt-[env(safe-area-inset-top)] pb-1.5 backdrop-blur-md shadow-glass-sm dark:border-[#3B82F6]/20 dark:bg-[#080D24]/90 dark:shadow-[0_4px_24px_rgba(3,6,20,0.6)] sm:px-6 sm:pb-0">
        <div className="flex items-center gap-2.5 min-w-0">
          {showSidebar && (
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              aria-expanded={sidebarOpen}
              aria-controls="sidebar-nav"
              aria-label="Toggle navigation menu"
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-[#CBD5E1] bg-white text-[#1D4ED8] transition hover:border-[#2563EB] hover:bg-[#EFF6FF] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#00E5FF] dark:hover:bg-[#172554] lg:hidden"
            >
              {sidebarOpen ? (
                <X className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Menu className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
              )}
            </button>
          )}
          <Link to={session ? '/dashboard' : '/'} className="flex min-h-[44px] items-center gap-2.5 py-1 min-w-0">
            <BrandLogo size="sm" />
            <span className="truncate text-base sm:text-lg font-bold tracking-tight text-[#0B122C] dark:text-[#F4F7FF]">
              E&#8209;Institute
            </span>
          </Link>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <NotificationBell />
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-xs font-semibold text-[#0B122C] shadow-glass-sm transition hover:border-[#2563EB] hover:bg-[#EFF6FF] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#F4F7FF] dark:hover:border-[#00E5FF]/50 dark:hover:bg-[#172554]"
          >
            {theme === 'light' ? (
              <Moon className="h-4 w-4 text-[#2563EB]" strokeWidth={2} aria-hidden="true" />
            ) : (
              <Sun className="h-4 w-4 text-[#00E5FF]" strokeWidth={2} aria-hidden="true" />
            )}
            <span className="hidden sm:inline">{theme === 'light' ? 'Dark' : 'Light'}</span>
          </button>

          {session && (
            <>
              <span
                title={user?.email ?? ''}
                className="hidden md:inline-block max-w-[210px] truncate rounded-lg border border-[#CBD5E1] bg-[#F4F7FC] px-3 py-2 text-xs font-medium text-[#475569] dark:border-[#3B82F6]/20 dark:bg-[#111B40] dark:text-[#B8C7E8]"
              >
                {user?.email}
              </span>
              <button
                type="button"
                onClick={handleLogout}
                aria-label="Sign out of portal"
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 shadow-glass-sm transition hover:bg-rose-100 hover:border-rose-300 dark:border-rose-500/30 dark:bg-rose-950/40 dark:text-rose-300 dark:hover:bg-rose-900/50"
              >
                <LogOut className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                <span className="hidden sm:inline">Logout</span>
              </button>
            </>
          )}
        </div>
      </header>

      <div className="flex flex-1 min-w-0">
        {/* Mobile Backdrop */}
        {showSidebar && sidebarOpen && (
          <div
            onClick={() => setSidebarOpen(false)}
            aria-hidden="true"
            className="print:hidden fixed inset-0 z-30 bg-[#030614]/65 backdrop-blur-sm lg:hidden"
          />
        )}

        {/* Sidebar Navigation */}
        {showSidebar && (
          <aside
            ref={asideRef}
            id="sidebar-nav"
            aria-label="Workspace sidebar"
            className={`print:hidden fixed top-16 bottom-0 left-0 z-40 flex flex-col shrink-0 overflow-y-auto overscroll-contain border-r border-[#CBD5E1] bg-white py-4 pb-[calc(1rem+env(safe-area-inset-bottom))] transition-[width,transform,padding] duration-200 ease-in-out dark:border-[#3B82F6]/20 dark:bg-[#080D24]/95 lg:sticky lg:top-16 lg:h-[calc(100svh-4rem)] lg:translate-x-0 ${
              sidebarCollapsed ? 'w-[min(18rem,86dvw)] px-3.5 lg:w-[78px] lg:px-2' : 'w-[min(18rem,86dvw)] px-3.5 lg:w-[264px]'
            } ${
              sidebarOpen ? 'translate-x-0 shadow-2xl' : '-translate-x-full'
            }`}
          >
            <div className="mb-3 flex items-center justify-between border-b border-[#E2E8F0] px-2 pb-3 dark:border-[#3B82F6]/20">
              <div className={`flex items-center gap-2 min-w-0 ${sidebarCollapsed ? 'lg:hidden' : ''}`}>
                <span className="truncate text-[11px] font-bold uppercase tracking-wider text-[#475569] dark:text-[#00E5FF]">
                  {role ? ROLE_LABELS[role] ?? role.replace(/_/g, ' ') : 'Workspace'}
                </span>
              </div>
              <button
                type="button"
                onClick={toggleSidebarCollapsed}
                aria-label={sidebarCollapsed ? 'Expand sidebar navigation' : 'Collapse sidebar navigation'}
                title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                className={`hidden lg:inline-flex h-11 w-11 items-center justify-center rounded-lg text-[#475569] hover:bg-[#EFF6FF] hover:text-[#2563EB] dark:text-[#B8C7E8] dark:hover:bg-[#111B40] dark:hover:text-[#00E5FF] ${sidebarCollapsed ? 'mx-auto' : ''}`}
              >
                {sidebarCollapsed ? (
                  <PanelLeftOpen className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
                ) : (
                  <PanelLeftClose className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                onClick={() => setSidebarOpen(false)}
                aria-label="Close navigation menu"
                className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-[#475569] hover:bg-[#EFF6FF] hover:text-[#1D4ED8] dark:text-[#B8C7E8] dark:hover:bg-[#111B40] dark:hover:text-[#00E5FF] lg:hidden"
              >
                <X className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
              </button>
            </div>

            {user?.email && (
              <div className="mb-3 rounded-lg border border-[#CBD5E1] bg-[#F4F7FC] px-3 py-2 text-xs text-[#475569] truncate md:hidden dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]">
                {user.email}
              </div>
            )}

            <div className={`mb-3 relative ${sidebarCollapsed ? 'lg:hidden' : ''}`}>
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B] dark:text-[#8294BC]" aria-hidden="true" />
              <input
                type="search"
                value={quickQuery}
                onChange={(e) => setQuickQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && quickNavResults.length > 0) {
                    e.preventDefault();
                    navigate(quickNavResults[0].path);
                    setQuickQuery('');
                    setSidebarOpen(false);
                  } else if (e.key === 'Escape') {
                    setQuickQuery('');
                  }
                }}
                aria-label="Filter navigation modules"
                placeholder="Search menu…"
                className="min-h-[44px] w-full rounded-lg border border-[#CBD5E1] bg-[#F4F7FC] pl-8 pr-3 py-1.5 text-xs text-[#0B122C] placeholder:text-[#64748B] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#F4F7FF] dark:placeholder:text-[#8294BC]"
              />
              {quickNavResults.length > 0 && (
                <div className="mt-1.5 max-h-56 overflow-y-auto rounded-xl border border-[#CBD5E1] bg-white p-1.5 shadow-lg dark:border-[#00E5FF]/30 dark:bg-[#0B122C]">
                  {quickNavResults.slice(0, 6).map((res) => (
                    <button
                      key={res.path}
                      type="button"
                      onClick={() => {
                        navigate(res.path);
                        setQuickQuery('');
                        setSidebarOpen(false);
                      }}
                      className="flex min-h-[44px] w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-semibold text-[#0B122C] hover:bg-[#EFF6FF] hover:text-[#2563EB] dark:text-[#F4F7FF] dark:hover:bg-[#172554] dark:hover:text-[#00E5FF]"
                    >
                      <span className="truncate">{res.label}</span>
                      {res.section && (
                        <span className="shrink-0 text-[11px] font-medium text-[#64748B] dark:text-[#8294BC]">
                          {res.section}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <nav aria-label="Primary" className="space-y-1">
              {navItems.map((item, idx) => {
                const Icon = item.icon;
                const prevSection = idx > 0 ? navItems[idx - 1].section : undefined;
                const showSectionHeader = Boolean(item.section && item.section !== prevSection);
                const hasChildren = Boolean(item.children && item.children.length > 0);
                const isDirectActive =
                  location.pathname === item.path ||
                  Boolean(item.matchPrefix && location.pathname.startsWith(item.matchPrefix));
                const hasActiveChild = Boolean(
                  item.children?.some(
                    (c) => location.pathname === c.path || location.pathname.startsWith(`${c.path}/`)
                  )
                );
                const isGroupOpen = openGroups[item.label] ?? hasActiveChild;
                const submenuId = `${submenuBaseId}-group-${idx}`;

                if (hasChildren && item.children) {
                  return (
                    <React.Fragment key={item.label}>
                      {showSectionHeader && (
                        <div className={`pt-4 pb-1 px-2.5 text-[11px] font-bold uppercase tracking-wider text-[#64748B] dark:text-[#8294BC] ${sidebarCollapsed ? 'lg:hidden' : ''}`}>
                          {item.section}
                        </div>
                      )}
                      <div>
                        <button
                          type="button"
                          title={item.label}
                          aria-label={sidebarCollapsed ? item.label : undefined}
                          aria-expanded={isGroupOpen}
                          aria-controls={submenuId}
                          onClick={() => {
                            if (sidebarCollapsed && isDesktop) {
                              setSidebarCollapsed(false);
                              setOpenGroups((prev) => ({ ...prev, [item.label]: true }));
                              return;
                            }
                            setOpenGroups((prev) => ({
                              ...prev,
                              [item.label]: !isGroupOpen,
                            }));
                          }}
                          className={`group flex min-h-[40px] w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-semibold transition-colors duration-150 ${
                            sidebarCollapsed ? 'lg:justify-center lg:px-0' : 'justify-between'
                          } ${
                            hasActiveChild
                              ? 'bg-[#EFF6FF] text-[#1D4ED8] border border-[#93C5FD] dark:bg-[#2979FF]/15 dark:text-[#00E5FF] dark:border-[#00E5FF]/35 dark:shadow-[0_0_14px_rgba(0,229,255,0.12)]'
                              : 'text-[#475569] hover:bg-[#EFF6FF]/60 hover:text-[#0B122C] dark:text-[#B8C7E8] dark:hover:bg-[#111B40] dark:hover:text-[#F4F7FF]'
                          }`}
                        >
                          <span className="flex items-center gap-2.5 min-w-0">
                            <Icon
                              className={`h-4 w-4 shrink-0 ${
                                hasActiveChild
                                  ? 'text-[#2563EB] dark:text-[#00E5FF]'
                                  : 'text-[#64748B] group-hover:text-[#2563EB] dark:text-[#8294BC] dark:group-hover:text-[#00E5FF]'
                              }`}
                              strokeWidth={1.75}
                              aria-hidden="true"
                            />
                            <span className={`leading-snug ${sidebarCollapsed ? 'lg:hidden' : ''}`}>{item.label}</span>
                          </span>
                          <ChevronDown
                            className={`h-4 w-4 shrink-0 transition-transform duration-150 ${
                              isGroupOpen ? 'rotate-180' : ''
                            } ${sidebarCollapsed ? 'lg:hidden' : ''}`}
                            strokeWidth={1.75}
                            aria-hidden="true"
                          />
                        </button>

                        {isGroupOpen && (
                          <ul
                            id={submenuId}
                            className={`mt-1 ml-3.5 space-y-1 border-l border-[#CBD5E1] pl-2.5 dark:border-[#3B82F6]/25 ${sidebarCollapsed ? 'lg:hidden' : ''}`}
                          >
                            {item.children.map((sub) => {
                              const SubIcon = sub.icon;
                              const subActive =
                                location.pathname === sub.path ||
                                location.pathname.startsWith(`${sub.path}/`);
                              return (
                                <li key={sub.path}>
                                  <Link
                                    to={sub.path}
                                    aria-current={subActive ? 'page' : undefined}
                                    onClick={() => setSidebarOpen(false)}
                                    className={`group flex min-h-[38px] items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] font-semibold transition-colors duration-150 ${
                                      subActive
                                        ? 'bg-gradient-to-r from-[#2563EB] to-[#2979FF] text-white shadow-glass-sm dark:shadow-[0_0_18px_rgba(41,121,255,0.38)] ring-1 ring-[#00E5FF]/35'
                                        : 'text-[#475569] hover:bg-[#EFF6FF]/60 hover:text-[#0B122C] dark:text-[#B8C7E8] dark:hover:bg-[#111B40] dark:hover:text-[#F4F7FF]'
                                    }`}
                                  >
                                    <SubIcon
                                      className={`h-3.5 w-3.5 shrink-0 ${
                                        subActive
                                          ? 'text-white'
                                          : 'text-[#64748B] group-hover:text-[#2563EB] dark:text-[#8294BC] dark:group-hover:text-[#00E5FF]'
                                      }`}
                                      strokeWidth={1.75}
                                      aria-hidden="true"
                                    />
                                    <span className="leading-snug">{sub.label}</span>
                                  </Link>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </div>
                    </React.Fragment>
                  );
                }

                return (
                  <React.Fragment key={item.path}>
                    {showSectionHeader && (
                      <div className={`pt-4 pb-1 px-2.5 text-[11px] font-bold uppercase tracking-wider text-[#64748B] dark:text-[#8294BC] ${sidebarCollapsed ? 'lg:hidden' : ''}`}>
                        {item.section}
                      </div>
                    )}
                    <Link
                      to={item.path}
                      title={item.label}
                      aria-label={sidebarCollapsed ? item.label : undefined}
                      aria-current={isDirectActive ? 'page' : undefined}
                      onClick={() => setSidebarOpen(false)}
                      className={`group relative flex min-h-[40px] items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-semibold transition-colors duration-150 ${
                        sidebarCollapsed ? 'lg:justify-center lg:px-0' : ''
                      } ${
                        isDirectActive
                          ? 'bg-gradient-to-r from-[#2563EB] to-[#2979FF] text-white shadow-glass-sm dark:shadow-[0_0_18px_rgba(41,121,255,0.38)] ring-1 ring-[#00E5FF]/35'
                          : 'text-[#475569] hover:bg-[#EFF6FF]/60 hover:text-[#0B122C] dark:text-[#B8C7E8] dark:hover:bg-[#111B40] dark:hover:text-[#F4F7FF]'
                      }`}
                    >
                      {isDirectActive && (
                        <span
                          aria-hidden="true"
                          className={`absolute left-1 top-2 bottom-2 w-0.5 rounded-full bg-white/90 ${sidebarCollapsed ? 'lg:hidden' : ''}`}
                        />
                      )}
                      <Icon
                        className={`h-4 w-4 shrink-0 ${
                          isDirectActive
                            ? sidebarCollapsed ? 'text-white' : 'text-white ml-1'
                            : 'text-[#64748B] group-hover:text-[#2563EB] dark:text-[#8294BC] dark:group-hover:text-[#00E5FF]'
                        }`}
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span className={`leading-snug ${sidebarCollapsed ? 'lg:hidden' : ''}`}>{item.label}</span>
                    </Link>
                  </React.Fragment>
                );
              })}
            </nav>

            <div className="mt-auto pt-4 space-y-2.5">
              <div className={`px-2 text-[11px] font-medium text-[#475569] dark:text-[#8294BC] ${sidebarCollapsed ? 'lg:hidden' : ''}`}>
                Atma Malik Institute (AMRIT)
              </div>

              <div className="border-t border-[#E2E8F0] pt-3 space-y-1 dark:border-[#3B82F6]/20">
                <Link
                  to="/change-password"
                  title="Password & Security"
                  aria-label={sidebarCollapsed ? 'Password & Security' : undefined}
                  aria-current={location.pathname === '/change-password' ? 'page' : undefined}
                  onClick={() => setSidebarOpen(false)}
                  className={`flex min-h-[44px] items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-semibold text-[#475569] hover:bg-[#EFF6FF] hover:text-[#2563EB] dark:text-[#B8C7E8] dark:hover:bg-[#111B40] dark:hover:text-[#00E5FF] ${sidebarCollapsed ? 'lg:justify-center lg:px-0' : ''}`}
                >
                  <KeyRound className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  <span className={sidebarCollapsed ? 'lg:hidden' : ''}>Password &amp; Security</span>
                </Link>
                <Link
                  to="/privacy"
                  title="Privacy & Data Policy"
                  aria-label={sidebarCollapsed ? 'Privacy & Data Policy' : undefined}
                  aria-current={location.pathname === '/privacy' ? 'page' : undefined}
                  onClick={() => setSidebarOpen(false)}
                  className={`flex min-h-[44px] items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-semibold text-[#475569] hover:bg-[#EFF6FF] hover:text-[#2563EB] dark:text-[#B8C7E8] dark:hover:bg-[#111B40] dark:hover:text-[#00E5FF] ${sidebarCollapsed ? 'lg:justify-center lg:px-0' : ''}`}
                >
                  <ShieldCheck className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  <span className={sidebarCollapsed ? 'lg:hidden' : ''}>Privacy &amp; Data Policy</span>
                </Link>
              </div>
            </div>
          </aside>
        )}

        {/* Main Content Viewport */}
        <main id="main-content" tabIndex={-1} className="flex-1 min-w-0 bg-transparent focus:outline-none">
          <div
            className={`mx-auto w-full max-w-7xl 2xl:max-w-[1520px] px-4 py-5 sm:px-6 sm:py-6 lg:px-8 lg:py-7 ${
              mobileTabs.length > 0 ? 'pb-24 md:pb-7' : ''
            }`}
          >
            {children}
          </div>
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar (< md) */}
      {showSidebar && mobileTabs.length > 0 && (
        <nav
          aria-label="Quick navigation"
          className="print:hidden fixed bottom-0 inset-x-0 z-20 flex items-center justify-around border-t border-[#CBD5E1] bg-white/95 px-1.5 pt-1 pb-[calc(0.25rem+env(safe-area-inset-bottom))] backdrop-blur-md shadow-[0_-4px_16px_rgba(11,18,44,0.08)] dark:border-[#3B82F6]/20 dark:bg-[#080D24]/95 dark:shadow-[0_-4px_24px_rgba(3,6,20,0.7)] md:hidden"
        >
          {mobileTabs.map((tab) => {
            const TabIcon = tab.icon;
            const active =
              location.pathname === tab.path ||
              Boolean(tab.matchPrefix && location.pathname.startsWith(tab.matchPrefix));
            return (
              <Link
                key={tab.path}
                to={tab.path}
                aria-current={active ? 'page' : undefined}
                className={`flex min-h-[48px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl px-1.5 py-1 text-[11px] font-semibold transition-colors ${
                  active
                    ? 'text-[#2563EB] bg-[#EFF6FF] dark:text-[#00E5FF] dark:bg-[#2979FF]/20 ring-1 ring-[#2563EB]/20 dark:ring-[#00E5FF]/35'
                    : 'text-[#475569] hover:text-[#0B122C] dark:text-[#B8C7E8] dark:hover:text-[#F4F7FF]'
                }`}
              >
                <TabIcon className="h-4 w-4 shrink-0" strokeWidth={active ? 2.25 : 1.75} aria-hidden="true" />
                <span className="truncate max-w-full leading-tight">{tab.label}</span>
              </Link>
            );
          })}
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            className="flex min-h-[48px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl px-1.5 py-1 text-[11px] font-semibold text-[#475569] hover:text-[#0B122C] dark:text-[#B8C7E8] dark:hover:text-[#F4F7FF]"
          >
            <Menu className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <span className="truncate leading-tight">Menu</span>
          </button>
        </nav>
      )}
    </div>
  );
};

export default Layout;
