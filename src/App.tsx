import React, { Suspense, lazy } from 'react';
import { Route, Routes, Navigate } from 'react-router-dom';
import { AuthContext } from './context/AuthContext';
import ProtectedRoute from './components/ProtectedRoute';
import Layout from './components/Layout';
import BrandLogo from './components/common/BrandLogo';

const Login = lazy(() => import('./pages/Login'));
const Home = lazy(() => import('./pages/Home'));
const PrivacyPolicyPage = lazy(() => import('./pages/PrivacyPolicyPage'));
const Dashboard = lazy(() => import('./pages/Dashboard'));
const ChangePasswordPage = lazy(() => import('./pages/ChangePasswordPage'));

const AdminDashboard = lazy(() => import('./pages/admin/AdminDashboard'));
const UsersList = lazy(() => import('./pages/admin/UsersList'));
const UserCreate = lazy(() => import('./pages/admin/UserCreate'));
const UserEdit = lazy(() => import('./pages/admin/UserEdit'));
const HodsList = lazy(() => import('./pages/admin/HodsList'));
const HodForm = lazy(() => import('./pages/admin/HodForm'));
const FacultyList = lazy(() => import('./pages/admin/FacultyPage').then((m) => ({ default: m.FacultyList })));
const FacultyForm = lazy(() => import('./pages/admin/FacultyPage').then((m) => ({ default: m.FacultyForm })));
const ClassroomsList = lazy(() => import('./pages/admin/ClassroomsPage').then((m) => ({ default: m.ClassroomsList })));
const ClassroomForm = lazy(() => import('./pages/admin/ClassroomsPage').then((m) => ({ default: m.ClassroomForm })));
const LabsList = lazy(() => import('./pages/admin/LabsPage').then((m) => ({ default: m.LabsList })));
const LabForm = lazy(() => import('./pages/admin/LabsPage').then((m) => ({ default: m.LabForm })));
const AdminReports = lazy(() => import('./pages/admin/AdminReports'));
const CampusSettingsPage = lazy(() => import('./pages/admin/CampusSettingsPage'));
const BranchesPage = lazy(() => import('./pages/admin/BranchesPage'));
const AdminStudentsPage = lazy(() => import('./pages/admin/AdminStudentsPage'));
const InstituteSessionsPage = lazy(() => import('./pages/admin/InstituteSessionsPage'));
const AdminMasterTimetablePage = lazy(() => import('./pages/admin/AdminMasterTimetablePage'));

const HodDashboard = lazy(() => import('./pages/hod/HodDashboard'));
const HodFacultyList = lazy(() => import('./pages/hod/HodFacultyPage').then((m) => ({ default: m.HodFacultyList })));
const HodFacultyForm = lazy(() => import('./pages/hod/HodFacultyPage').then((m) => ({ default: m.HodFacultyForm })));
const HodStudentsPage = lazy(() => import('./pages/hod/HodStudentsPage'));
const HodAllocationsPage = lazy(() => import('./pages/hod/HodAllocationsPage'));
const HodTimetablePage = lazy(() => import('./pages/hod/HodTimetablePage'));
const HodMasterTimetablePage = lazy(() => import('./pages/hod/HodMasterTimetablePage'));
const HodAdjustmentsPage = lazy(() => import('./pages/hod/HodAdjustmentsPage'));
const HodStudentReportsPage = lazy(() => import('./pages/hod/HodStudentReportsPage'));
const HodFacultyReportsPage = lazy(() => import('./pages/hod/HodFacultyReportsPage'));
const HodReportFormatsPage = lazy(() => import('./pages/hod/HodReportFormatsPage'));
const HodAttendanceCorrectionsPage = lazy(() => import('./pages/hod/HodAttendanceCorrectionsPage'));
const HodClassroomsPage = lazy(() => import('./pages/hod/HodClassroomsPage'));
const HodLabsPage = lazy(() => import('./pages/hod/HodLabsPage'));
const HodSubjectsPage = lazy(() => import('./pages/hod/HodSubjectsPage'));
const HodPracticalAttendancePage = lazy(() => import('./pages/hod/HodPracticalAttendancePage'));
const HodEventsPage = lazy(() => import('./pages/hod/HodEventsPage'));

const FacultyDashboard = lazy(() => import('./pages/faculty/FacultyDashboard'));
const FacultyAttendancePage = lazy(() => import('./pages/faculty/FacultyAttendancePage'));
const FacultyPracticalsPage = lazy(() => import('./pages/faculty/FacultyPracticalsPage'));
const FacultyAssignmentsPage = lazy(() => import('./pages/faculty/FacultyAssignmentsPage'));
const FacultyQuestionBankPage = lazy(() => import('./pages/faculty/FacultyQuestionBankPage'));
const FacultyNotesPage = lazy(() => import('./pages/faculty/FacultyNotesPage'));
const FacultyAnnouncementsPage = lazy(() => import('./pages/faculty/FacultyAnnouncementsPage'));
const FacultyCourseFilesPage = lazy(() => import('./pages/faculty/FacultyCourseFilesPage'));
const FacultyDefaultersPage = lazy(() => import('./pages/faculty/FacultyDefaultersPage'));

const StudentDashboard = lazy(() => import('./pages/student/StudentDashboard'));
const StudentPracticalsPage = lazy(() => import('./pages/student/StudentPracticalsPage'));
const StudentAssignmentsPage = lazy(() => import('./pages/student/StudentAssignmentsPage'));
const StudentQuestionBankPage = lazy(() => import('./pages/student/StudentQuestionBankPage'));
const StudentEventsPage = lazy(() => import('./pages/student/StudentEventsPage'));

const LabAssistantDashboard = lazy(() => import('./pages/lab/LabAssistantDashboard'));
const LabSystemsPage = lazy(() => import('./pages/lab/LabSystemsPage'));
const LabStatusPage = lazy(() => import('./pages/lab/LabStatusPage'));
const LabReportsPage = lazy(() => import('./pages/lab/LabReportsPage'));

const ActivityCoordinatorDashboard = lazy(() => import('./pages/activity/ActivityCoordinatorDashboard'));
const AddActivityPage = lazy(() => import('./pages/activity/AddActivityPage'));
const ActivityListPage = lazy(() => import('./pages/activity/ActivityListPage'));

const TimetableCoordinatorDashboard = lazy(() => import('./pages/timetable/TimetableCoordinatorDashboard'));
const TimetableManagePage = lazy(() => import('./pages/timetable/TimetableManagePage'));
const FacultyAdjustmentPage = lazy(() => import('./pages/timetable/FacultyAdjustmentPage'));
const TimetableViewsPage = lazy(() => import('./pages/timetable/TimetableViewsPage'));

const RouteFallback: React.FC = () => (
  <div className="flex min-h-[50vh] flex-col items-center justify-center space-y-3 text-[#3E4C6E] dark:text-[#B8C7E8]" role="status">
    <BrandLogo size="md" />
    <div className="h-7 w-7 animate-spin rounded-full border-[3px] border-[#2563EB] border-t-transparent dark:border-[#00E5FF] dark:border-t-transparent" />
    <p className="text-xs font-medium">Loading…</p>
  </div>
);

const App: React.FC = () => {
  const { session, loading } = React.useContext(AuthContext);

  if (loading) {
    return (
      <Layout>
        <div className="flex min-h-[60vh] flex-col items-center justify-center space-y-3 text-[#3E4C6E] dark:text-[#B8C7E8]" role="status">
          <BrandLogo size="lg" highRes />
          <div className="h-8 w-8 animate-spin rounded-full border-[3px] border-[#2563EB] border-t-transparent dark:border-[#00E5FF] dark:border-t-transparent" />
          <p className="text-sm font-medium">Loading session…</p>
        </div>
      </Layout>
    );
  }

  return (
    <Layout>
      <Suspense fallback={<RouteFallback />}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/login" element={<Login />} />
          <Route path="/privacy" element={<PrivacyPolicyPage />} />
        <Route
          path="/dashboard"
          element={
            <ProtectedRoute>
              <Dashboard />
            </ProtectedRoute>
          }
        />

        <Route
          path="/change-password"
          element={
            <ProtectedRoute>
              <ChangePasswordPage />
            </ProtectedRoute>
          }
        />

        {/* ── Admin routes (High-Level Protected) ── */}
        <Route
          path="/admin"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <AdminDashboard />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/branches"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <BranchesPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/students"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <AdminStudentsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/sessions"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <InstituteSessionsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/users"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <UsersList />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/users/create"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <UserCreate />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/users/edit/:id"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <UserEdit />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/hods"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <HodsList />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/hods/create"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <HodForm />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/hods/edit/:id"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <HodForm />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/faculty"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <FacultyList />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/faculty/create"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <FacultyForm />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/faculty/edit/:id"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <FacultyForm />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/classrooms"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <ClassroomsList />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/classrooms/create"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <ClassroomForm />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/classrooms/edit/:id"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <ClassroomForm />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/labs"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <LabsList />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/labs/create"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <LabForm />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/labs/edit/:id"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <LabForm />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/master-timetable"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <AdminMasterTimetablePage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/reports"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <AdminReports />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/campus-settings"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <CampusSettingsPage />
            </ProtectedRoute>
          }
        />

        {/* ── HOD routes (High-Level Protected) ── */}
        <Route
          path="/hod"
          element={
            <ProtectedRoute allowedRoles={['HOD']}>
              <HodDashboard />
            </ProtectedRoute>
          }
        />
        <Route
          path="/hod/faculty"
          element={
            <ProtectedRoute allowedRoles={['HOD']}>
              <HodFacultyList />
            </ProtectedRoute>
          }
        />
        <Route
          path="/hod/faculty/create"
          element={
            <ProtectedRoute allowedRoles={['HOD']}>
              <HodFacultyForm />
            </ProtectedRoute>
          }
        />
        <Route
          path="/hod/faculty/edit/:id"
          element={
            <ProtectedRoute allowedRoles={['HOD']}>
              <HodFacultyForm />
            </ProtectedRoute>
          }
        />
        <Route
          path="/hod/students"
          element={
            <ProtectedRoute allowedRoles={['HOD']}>
              <HodStudentsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/hod/allocations"
          element={
            <ProtectedRoute allowedRoles={['HOD']}>
              <HodAllocationsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/hod/timetable"
          element={
            <ProtectedRoute allowedRoles={['HOD']}>
              <HodTimetablePage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/hod/master-timetable"
          element={
            <ProtectedRoute allowedRoles={['HOD']}>
              <HodMasterTimetablePage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/hod/adjustments"
          element={
            <ProtectedRoute allowedRoles={['HOD']}>
              <HodAdjustmentsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/hod/reports/students"
          element={
            <ProtectedRoute allowedRoles={['HOD']}>
              <HodStudentReportsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/hod/reports/faculty"
          element={
            <ProtectedRoute allowedRoles={['HOD']}>
              <HodFacultyReportsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/hod/report-formats"
          element={
            <ProtectedRoute allowedRoles={['HOD']}>
              <HodReportFormatsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/hod/attendance-corrections"
          element={
            <ProtectedRoute allowedRoles={['HOD']}>
              <HodAttendanceCorrectionsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/hod/classrooms"
          element={
            <ProtectedRoute allowedRoles={['HOD']}>
              <HodClassroomsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/hod/labs"
          element={
            <ProtectedRoute allowedRoles={['HOD']}>
              <HodLabsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/hod/subjects"
          element={
            <ProtectedRoute allowedRoles={['HOD']}>
              <HodSubjectsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/hod/practicals"
          element={
            <ProtectedRoute allowedRoles={['HOD']}>
              <HodPracticalAttendancePage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/hod/events"
          element={
            <ProtectedRoute allowedRoles={['HOD']}>
              <HodEventsPage />
            </ProtectedRoute>
          }
        />

        {/* ── Faculty routes (High-Level Protected) ── */}
        <Route
          path="/faculty"
          element={
            <ProtectedRoute allowedRoles={['FACULTY']}>
              <FacultyDashboard />
            </ProtectedRoute>
          }
        />
        <Route
          path="/faculty/attendance"
          element={
            <ProtectedRoute allowedRoles={['FACULTY']}>
              <FacultyAttendancePage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/faculty/practicals"
          element={
            <ProtectedRoute allowedRoles={['FACULTY']}>
              <FacultyPracticalsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/faculty/assignments"
          element={
            <ProtectedRoute allowedRoles={['FACULTY']}>
              <FacultyAssignmentsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/faculty/question-bank"
          element={
            <ProtectedRoute allowedRoles={['FACULTY']}>
              <FacultyQuestionBankPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/faculty/notes"
          element={
            <ProtectedRoute allowedRoles={['FACULTY']}>
              <FacultyNotesPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/faculty/announcements"
          element={
            <ProtectedRoute allowedRoles={['FACULTY']}>
              <FacultyAnnouncementsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/faculty/course-files"
          element={
            <ProtectedRoute allowedRoles={['FACULTY']}>
              <FacultyCourseFilesPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/faculty/defaulters"
          element={
            <ProtectedRoute allowedRoles={['FACULTY']}>
              <FacultyDefaultersPage />
            </ProtectedRoute>
          }
        />

        {/* ── Student routes (High-Level Protected) ── */}
        <Route
          path="/student"
          element={
            <ProtectedRoute allowedRoles={['STUDENT']}>
              <StudentDashboard />
            </ProtectedRoute>
          }
        />
        <Route
          path="/student/practicals"
          element={
            <ProtectedRoute allowedRoles={['STUDENT']}>
              <StudentPracticalsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/student/assignments"
          element={
            <ProtectedRoute allowedRoles={['STUDENT']}>
              <StudentAssignmentsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/student/question-bank"
          element={
            <ProtectedRoute allowedRoles={['STUDENT']}>
              <StudentQuestionBankPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/student/events"
          element={
            <ProtectedRoute allowedRoles={['STUDENT']}>
              <StudentEventsPage />
            </ProtectedRoute>
          }
        />

        {/* ── Lab Assistant routes (High-Level Protected) ── */}
        <Route
          path="/lab-assistant"
          element={
            <ProtectedRoute allowedRoles={['LAB_ASSISTANT']}>
              <LabAssistantDashboard />
            </ProtectedRoute>
          }
        />
        <Route
          path="/lab-assistant/systems"
          element={
            <ProtectedRoute allowedRoles={['LAB_ASSISTANT']}>
              <LabSystemsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/lab-assistant/status"
          element={
            <ProtectedRoute allowedRoles={['LAB_ASSISTANT']}>
              <LabStatusPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/lab-assistant/reports"
          element={
            <ProtectedRoute allowedRoles={['LAB_ASSISTANT']}>
              <LabReportsPage />
            </ProtectedRoute>
          }
        />

        {/* ── Activity Coordinator routes (High-Level Protected) ── */}
        <Route
          path="/activity-coordinator"
          element={
            <ProtectedRoute allowedRoles={['ACTIVITY_COORDINATOR']}>
              <ActivityCoordinatorDashboard />
            </ProtectedRoute>
          }
        />
        <Route
          path="/activity-coordinator/add"
          element={
            <ProtectedRoute allowedRoles={['ACTIVITY_COORDINATOR']}>
              <AddActivityPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/activity-coordinator/activities"
          element={
            <ProtectedRoute allowedRoles={['ACTIVITY_COORDINATOR']}>
              <ActivityListPage />
            </ProtectedRoute>
          }
        />

        {/* ── Time Table Coordinator routes (High-Level Protected) ── */}
        <Route
          path="/timetable-coordinator"
          element={
            <ProtectedRoute allowedRoles={['TIME_TABLE_COORDINATOR']}>
              <TimetableCoordinatorDashboard />
            </ProtectedRoute>
          }
        />
        <Route
          path="/timetable-coordinator/manage"
          element={
            <ProtectedRoute allowedRoles={['TIME_TABLE_COORDINATOR']}>
              <TimetableManagePage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/timetable-coordinator/adjustments"
          element={
            <ProtectedRoute allowedRoles={['TIME_TABLE_COORDINATOR']}>
              <FacultyAdjustmentPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/timetable-coordinator/views"
          element={
            <ProtectedRoute allowedRoles={['TIME_TABLE_COORDINATOR']}>
              <TimetableViewsPage />
            </ProtectedRoute>
          }
        />

        <Route path="*" element={<Navigate replace to={session ? '/dashboard' : '/login'} />} />
        </Routes>
      </Suspense>
    </Layout>
  );
};

export default App;
