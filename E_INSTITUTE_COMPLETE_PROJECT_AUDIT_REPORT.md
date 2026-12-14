# E-INSTITUTE — Complete Project Audit, Security Review & QA Report

**Audit Date:** 2026-12-01  
**Target Workspace:** `G:\E-INSTITUTE`  
**Audit Scope:** Strictly Read-Only Comprehensive Audit (Frontend, Auth, Business Logic, Edge Function, Supabase Database Schema/Migrations `001`–`020` & `complete_schema.sql`, RLS Policies, Storage, Security, UI/UX, Responsive Design, Dark Mode, Performance, Build & QA)  
**Target Environment Reality:** Supabase CLI (`supabase`) is not installed locally and Google Chrome remote debugging (`DevToolsActivePort`) was unavailable during the audit, so live browser E2E flows and live remote database execution are explicitly classified as **BLOCKED** rather than assumed passing. Zero source files, migrations, policies, or dependencies were modified during this audit.

---

## 1. Executive Summary

- **Overall Project Health:** **NOT PRODUCTION-READY (Red / Critical Blockers Present)**  
  While E-INSTITUTE has a substantial feature surface (38 pages across 7 active roles + `PARENT`, Amethyst Glassmorphism design system, a newly built 7-module Admin ERP suite, and 20 SQL migrations), a deep code, database, and security audit reveals **multiple P0 (Critical) security vulnerabilities, broken table RLS states, missing backend attendance synchronization, schema drift, and silent UX/UI defects** that preclude immediate production deployment.
- **Current Development Status:**  
  Feature-rich MVP / late-stage prototype (~25,064 LOC across 80 `.ts`/`.tsx` files + 1 Deno Edge Function + 20 SQL migrations). The project compiles cleanly under `tsc --noEmit` and `vite build` (`0` build errors), yet static compilation masks severe runtime and security defects inside SQL migrations, RLS policies, client-only enforcement checks, and unapplied migrations.
- **Top Production Blockers (Why Not Ready Today):**
  1. **P0 — Trivial Database Privilege Escalation to `ADMIN`:** `public.is_admin()` in both `017_fix_recursion_subject_allocations.sql:51` and `020_institute_admin_system.sql:386` trusts client-editable `auth.jwt()->'user_metadata'->>'role' = 'ADMIN'`. Any authenticated user can self-escalate via `supabase.auth.updateUser({ data: { role: 'ADMIN' } })`. Additionally, `handle_new_user()` (`020:686`) trusts signup metadata `role` if public signup is enabled.
  2. **P0 — Institute-Wide Student Privacy Breach (Table & Storage RLS):** `017:401-403` (`theory_records_select_authenticated`) exposes ALL students' attendance records to `auth.uid() IS NOT NULL`; `016:893-907` (`storage_role_select`) lets every `STUDENT` read/download **all** files in `e-institute-files` (including other students' `assignment-submissions/*` & `practical-submissions/*` and faculty-only `course-files/*`), overwriting `012_storage_rls_hardening.sql`.
  3. **P0 — Cross-Branch HOD Account Takeover & Sabotage (`019`):** `hod_manage_staff_profiles` (`019:11-21`) lets any HOD in Branch A update/disable/delete ANY `FACULTY` or `LAB_ASSISTANT` profile across ALL branches.
  4. **P0 — `seating_allocations` Completely Deadlocked (`017`):** `017:34` dropped all policies on `seating_allocations` and enabled RLS (`:205`) without recreating any policy. Both Admin and HOD Seating Allocation views fail RLS completely.
  5. **P0 — Student Self-Grading & Tampering (`016`):** `student_update_own_practical_submissions` (`016:595-602`) allows students to update `marks_obtained` and `status = 'EVALUATED'` directly.
  6. **P0 — Stored XSS in HTML Reports:** Unescaped interpolation in `ActivityListPage.tsx:122-158` (`text/html`) and raw HTML templates in `HodReportFormatsPage.tsx:94-96` + `reportGenerator.ts:77-99`.
  7. **P0 — Pending Backend Deployment:** `020_institute_admin_system.sql` and `supabase/functions/admin-hod-manager/index.ts` have not yet been deployed to live Supabase, and Diploma Computer vs. Degree Computer separation breaks across HOD, Faculty, Student, and Timetable modules whenever `branch_id` / `academic_level` is omitted.
  8. **P1 — Unsynchronized Student Attendance Percentages & Stale Defaulters:** No trigger or backend calculation updates `students.attendance_percentage` or `students.is_defaulter`, leaving Student Dashboard, Faculty Defaulters, and HOD Student Reports reading static defaults (`100%` / `false`).

---

## 2. Module-Wise Status

> Status Key:  
> - **Implemented:** Feature code exists in frontend/backend.  
> - **Verified (Static):** Compiled & inspected structurally in code (`tsc`/`vite build`). *(Live Supabase/Chrome runtime tests are tracked in Section 11 under `BLOCKED`.)*  
> - **Partially Working:** Works in common happy path or code compiles, but has verified logic/security/schema/UX gaps.  
> - **Not Working:** Broken by design or deadlocked by RLS/schema in current codebase.  
> - **Missing:** Required real-world ERP capability absent from codebase.  
> - **Not Tested (Runtime Blocked):** Runtime browser/DB execution not performed due to unavailable Chrome debug port & unexecuted pending migrations.

| Module / Component | Route / File Path | Status | Evidence & Notes |
| :--- | :--- | :--- | :--- |
| **Authentication & Session Security** | `/login`, `Login.tsx`, `AuthContext.tsx`, `ProtectedRoute.tsx`, `security.ts` | **Partially Working** (Static verified; Runtime **Not Tested**) | PKCE flow, token refresh, inactivity logout, and strong password checks work structurally, but `<Login />` unmounts on `onAuthStateChange('SIGNED_IN')` wiping disabled-account error messages (`AuthContext.tsx:234`), and lockout/bot-check are client-side only (`localStorage`). |
| **First-Login Password Change** | `/change-password`, `ChangePasswordPage.tsx` | **Implemented / Partially Working** (Runtime **Not Tested**) | Redirects via `mustChangePassword`, enforces strong password, calls `clear_must_change_password` RPC (requires migration `020`), but skips verifying old/temporary password. |
| **Admin Dashboard Overview** | `/admin`, `AdminDashboard.tsx` | **Implemented / Partially Working** | Queries all 12 real metrics (`branches`, `students`, `faculty`, `hods`, sessions, practicals, timetables). Bug: omits `academic_level, branch_id, session_status` from session queries so shared-branch today counts return `0` and cancelled sessions are included. |
| **Admin Branch Management CRUD** | `/admin/branches`, `BranchesPage.tsx`, `020` | **Implemented / Runtime Not Tested** | Complete Diploma/Degree separated CRUD + 12-branch seed + dependency check RPC (`020`), but depends on unexecuted `020` migration and editing branch name does not sync denormalized text `branch` across legacy tables. |
| **Admin Faculty Overview & CRUD** | `/admin/faculty*`, `FacultyPage.tsx` | **Partially Working** | Deduplicated branch-wise counts & subject allocation drilldown implemented; **does NOT create/sync/ban `auth.users` or `profiles`**. |
| **Admin Student Overview** | `/admin/students`, `AdminStudentsPage.tsx` | **Implemented / Partially Working** | Diploma vs Degree + class/year/semester stats work; roster capped visually at 200 rows; no Admin add/edit/import for students. |
| **Admin HOD Management & Edge Function** | `/admin/hods*`, `HodsList.tsx`, `HodForm.tsx`, `admin-hod-manager/index.ts` | **Implemented / Partially Working** | Full lifecycle UI + Edge Function + SQL RPC fallback; **bug:** `FunctionsHttpError` reads `data?.error` (`null`), masking Edge error messages; `replaceExisting` in Edge Function isn't atomic on rollback; requires `020` + Edge deploy. |
| **Admin Academic Sessions Monitor** | `/admin/sessions`, `InstituteSessionsPage.tsx` | **Implemented / Partially Working** | Unifies logged theory, practicals, and unlogged today timetables with enrolled/present counts; breaks on pre-020 DB (selects missing `academic_level, branch_id`), `CANCELLED` status is dead code (`session_status` omitted), header sort `<button>` hidden in print CSS. |
| **Admin Reports & Exports (17 Reports)** | `/admin/reports`, `AdminReports.tsx`, `pdfExport.ts`, `exportUtils.ts` | **Implemented / Partially Working** | 17 reports + PDF/Excel/CSV/Print; `lg:grid-cols-8` squeezes date inputs; CSV omits header filter rows; `STUDENT_ATTENDANCE` omits practical attendance and falls back to stale `students.attendance_percentage`. |
| **Admin Users, Classrooms, Labs, Campus Settings** | `/admin/users*`, `/admin/classrooms*`, `/admin/labs*`, `CampusSettingsPage.tsx` | **Partially Working** | `UsersList` delete & `UserEdit` only mutate `profiles`, leaving `auth.users` & role tables orphaned/desynced. `UserCreate` client `signUp` risks session hijack. `ClassroomsPage`/`LabsPage` omit `014`/`020` fields. `CampusSettingsPage` cannot edit `attendance_threshold`. |
| **HOD Dashboard** | `/hod`, `HodDashboard.tsx`, `HodCharts.tsx`, `HodNotificationPopover.tsx` | **Implemented / Partially Working** | Paginated scoped queries, dynamic `campus_settings.attendance_threshold`, 1-to-1 today pending matching, explicit `queryErrors` UI guards; lacks `branch_id`/`academic_level` (Diploma vs Degree Computer leakage), ignores `session_status`/`students.status`, popover clips left on `640px`–`1023px`. |
| **HOD Academics (Students, Faculty, Classrooms, Labs, Subjects)** | `HodStudentsPage.tsx`, `HodFacultyPage.tsx`, `HodClassroomsPage.tsx`, `HodLabsPage.tsx`, `HodSubjectsPage.tsx` | **Partially Working** | None paginate (>1000 cap); `HodFacultyList` stamps other branches' lab assistants into HOD's dept (`L113-128`) & deletes profiles ignoring errors/cascades; `HodClassrooms`/`Labs`/`Subjects` lack frontend dept isolation; `HodSubjects` omits `semester` in duplicate check & ignores `subjects`/`class_subjects` (`014`). |
| **HOD Allocations (Seating Allocation Tab)** | `/hod/allocations`, `HodAllocationsPage.tsx` | **Not Working (RLS Deadlock)** | `017:34,205` dropped all RLS policies on `seating_allocations`; one failing query aborts loading all 5 tabs (`L59-64`). |
| **HOD Timetable, Corrections, Practicals & Reports** | `HodTimetablePage.tsx`, `HodAttendanceCorrectionsPage.tsx`, `HodPracticalAttendancePage.tsx`, `Hod*Reports*` | **Partially Working** | Missing Diploma/Degree isolation; `HodStudentReportsPage` reads stale `students.attendance_percentage` (`100%`) + hardcoded `75%` + no-op Period selector; `HodReportFormatsPage` allows raw HTML upload (XSS). |
| **Faculty Module (8 Pages)** | `/faculty*`, `src/pages/faculty/*` | **Partially Working** | Theory session & attendance save works cleanly on happy path, but geofence is client-only, `attendance_records` unpaginated/unfiltered, `students.attendance_percentage` never updates, `FacultyDefaultersPage` shows all branches (<75 hardcoded), 3 Excel exports lack formula sanitization, dropdown changes trigger full reloads, and `017` RLS lets any faculty edit/delete any other faculty's records. |
| **Student Module (4 Pages)** | `/student*`, `src/pages/student/*` | **Partially Working / Insecure** | Practical & assignment submission works on happy path, but **absent** practical attendance is never marked, non-atomic submit can lock out student with `PENDING`, `StudentDashboard` shows static `100%` + cross-branch announcements, `StudentEventsPage` lacks branch/date validation, missing Student Timetable & Subject Attendance pages, and `016`/`017` RLS exposes other students' records and storage files. |
| **Lab Assistant Module** | `/lab-assistant*`, `src/pages/lab/*` | **Partially Working** | Live lab logging works; `LabReportsPage` `DAY/WEEK/MONTH/SEM` mode never groups logs, checks nonexistent `'AVAILABLE'`/`'OCCUPIED'` status badges, template HTML export is XSS-vulnerable, and queries leak other labs via `016:826`. |
| **Activity Coordinator Module** | `/activity-coordinator*`, `src/pages/activity/*` | **Partially Working** | Add/list/delete activities work; HTML report export has **Stored XSS** (`ActivityListPage.tsx:122-158`), Excel export lacks formula sanitization, cannot edit events or view `event_attendance`/`event_feedback`, `AddActivityPage` omits `target_branch`/`target_class`/`description`. |
| **Timetable Coordinator Module** | `/timetable-coordinator*`, `src/pages/timetable/*` | **Partially Working** | `FacultyAdjustmentPage` has **no** time conflict check, skips `academic_level`/`year`, and replacement faculty cannot take attendance (`FacultyAttendancePage` reads `subject_allocations`, not `timetables`). |
| **Parent Portal (`PARENT` Role)** | `Dashboard.tsx`, `App.tsx`, `AuthContext.tsx` | **Missing / Stub Only** | Role exists in DB check, `AuthContext`, and `UserCreate`, but has zero child-linking schema, zero pages, and only a logout screen. |

---

## 3. Frontend Audit

### 3.1 UI/UX & Component Consistency Bugs
- **Broken Light-Mode Card Backgrounds (`src/pages/Home.tsx:8`, `src/pages/Login.tsx:272`):** Both use ungenerated Tailwind class `bg-white/92`. Tailwind v3.4.1 only generates multiples of 5 (`90`, `95`); `bg-white\/92` was confirmed **absent** from `dist/assets/index-BWayQs3E.css`, rendering the hero and login containers transparent in Light Mode.
- **Form Submit / Validation Inconsistencies:**
  - `BranchesPage.tsx:545`, `FacultyPage.tsx:610`, `HodForm.tsx:353`, `CampusSettingsPage.tsx:120`, and `AdminCrudForm.tsx:143` omit `noValidate`, mixing native browser validation tooltips with React `alert-error` banners.
  - `AdminCrudForm.tsx:104-115` permits `0` and decimals for `type="number"`, triggering Postgres `22P02` errors on integer columns (`classrooms.capacity`), and omits a Cancel button.
  - Uncontrolled `<input type="file">` fields stay populated after upload on `HodReportFormatsPage.tsx:121`, `FacultyAssignmentsPage.tsx:107`, `FacultyNotesPage.tsx:93`, `FacultyCourseFilesPage.tsx:87`, `StudentPracticalsPage.tsx:135`, and `StudentAssignmentsPage.tsx:106`.
- **Full-Page Loading Flash on Filter/Dropdown Change:**
  - `HodStudentReportsPage.tsx:55`, `HodFacultyReportsPage.tsx:53`, `FacultyAttendancePage.tsx:125`, `FacultyPracticalsPage.tsx:71`, `FacultyAssignmentsPage.tsx:66`, `FacultyNotesPage.tsx:54`, `FacultyCourseFilesPage.tsx:54`, `FacultyDefaultersPage.tsx:58`, `LabStatusPage.tsx:53`, and `FacultyAdjustmentPage.tsx:43` include dropdown/filter state in `useCallback` fetch dependencies — changing a select option re-fetches all tables and wipes form state with a loading spinner.
- **URL Search Param Desync (`AdminStudentsPage.tsx:38-41`, `HodsList.tsx:47-50`, `InstituteSessionsPage.tsx:93-112`):** Filters read `useSearchParams()` only on initial mount; clicking dashboard KPI links while already on or switching between parameterized routes fails to update filters.
- **Missing Form Labels & Empty States:**
  - `HodTimetablePage.tsx:274-420`, `TimetableManagePage.tsx:272-430`, `HodSubjectsPage.tsx:237-321`, `HodStudentsPage.tsx:389-496`, `HodAllocationsPage.tsx:196-467` omit `<label>`/`aria-label` on form & time inputs.
  - Blank header-only `<table>` shells appear with zero records in `HodAllocationsPage.tsx` (5 tabs), `HodStudentReportsPage.tsx`, `HodFacultyReportsPage.tsx`, `UsersList.tsx`, and `FacultyPracticalsPage.tsx` (attendance/submissions).

### 3.2 Navigation, Routing & Layout Bugs
- **Role Pending Loop without Logout Inside Card:** `ProtectedRoute.tsx:45-65` intercepts `!role` with `"Role Verification Pending"`, making `Dashboard.tsx:36` unreachable dead code, and lacks a Sign Out button inside the card (relying solely on the header Logout button).
- **Authenticated Access to `/` & `/login`:** `Home.tsx` and `Login.tsx` never redirect signed-in users to their role dashboard (`ErrorBoundary.tsx:27` also hard-navigates logged-in users to `/login`).
- **Sidebar Visible on `/change-password`:** `Layout.tsx:162` renders the role sidebar even when `mustChangePassword === true`.
- **Mobile Backdrop Covers Hamburger Toggle (`Layout.tsx:171,249`):** Both `<header>` and backdrop use `z-30`; DOM order puts backdrop on top of `<header>`, covering the top-left menu toggle when open.

### 3.3 Responsive Audit (`1920px` down to `360px`)
- **`HodNotificationPopover.tsx:85` Clipping at `640px`–`1023px` & `backdrop-blur-xl` Containing Block:**
  - In `HodDashboard.tsx:1484,1513`, header actions wrap left below the title until `lg:`. `sm:right-0 sm:w-96` (`384px`) clips ~209px off the **left edge** at `768px`. Inside `.card-fintech` (`backdrop-blur-xl`), mobile `fixed inset-x-4 top-20` anchors to the card instead of the viewport.
- **Crushed Double Date Inputs at `lg:` (`AdminReports.tsx:745,819-822`):** `lg:grid-cols-8` alongside the `272px` sidebar gives ~65–95px per column at `1024px`, shrinking `<div className="flex gap-1">` (`w-1/2`) date inputs to ~32–45px each.
- **`lg:` (`1024px`) Tight Multi-Column Grids:** `InstituteSessionsPage.tsx:607` (`lg:grid-cols-6`), `HodStudentReportsPage.tsx:145` (`lg:grid-cols-6`), `HodTimetablePage.tsx:273` (`lg:grid-cols-5`), and `AdminDashboard.tsx:356` (`lg:grid-cols-4` with non-wrapping badges in ~112px card inner width) clip/squeeze controls at `1024px`.
- **`360px` Narrow Mobile Tightness:**
  - `grid-cols-2` without `grid-cols-1` base (`BranchesPage.tsx:384,642`, `FacultyPage.tsx:215`, `HodsList.tsx:358`, `InstituteSessionsPage.tsx:555`, `HodStudentsPage.tsx:460`, `HodDashboard.tsx:2649`) leaves ~116–134px inner card width.
  - `HodCharts.tsx` (`viewBox="0 0 640 210"`, `h-52`): SVG text scales down to ~4.7px on `360px` screens.
  - `LabReportsPage.tsx:180`, `HodStudentReportsPage.tsx:207`, `HodFacultyReportsPage.tsx:128`: `<select>` controls without `w-full max-w-full` risk overflow on long template names.
  - `src/index.css:55`: `body { overflow-x: hidden; }` coerces vertical overflow behavior, risking interference with sticky header/sidebar (`overflow-x: clip` avoids this).

### 3.4 Light & Dark Mode Theme + Print CSS + Modal Accessibility Audit
- **Dark-Mode FOUC (`index.html`, `ThemeProvider.tsx:16-39`):** No pre-paint theme script in `index.html`; `useState('light')` initializes Light Mode and Effect 2 temporarily overwrites saved `'dark'` in `localStorage` before Effect 1 updates state.
- **Verified WCAG AA Contrast Failures in Dark Mode:**
  - Critical (`1.9:1–2.49:1` on `#190B2B` / `#1D0D33`): `text-[#524666]` without `dark:text-*` (`BranchesPage.tsx:636`), and `text-[#7038A5]` without `dark:text-*` (`AdminDashboard.tsx:616`, `AdminReports.tsx:738`, `AdminStudentsPage.tsx:335`, `BranchesPage.tsx:637`, `FacultyPage.tsx:334,428`, `InstituteSessionsPage.tsx:565,589`, `HodCharts.tsx:187` `<rect stroke>`).
  - AA Fail (`<= 3.42:1`): `text-[#706483]` without `dark:text-*` across `AdminDashboard.tsx:746`, `AdminStudentsPage.tsx:291,362`, `BranchesPage.tsx:409`, `FacultyPage.tsx:364,421`, `HodForm.tsx:475` (dark hover `#4B1E7A` = ~1.5:1), `HodsList.tsx:413,487,731,774`, `InstituteSessionsPage.tsx:611`; `text-rose-600` without `dark:text-rose-400` (`AdminStudentsPage.tsx:296`); skeletons `bg-[#F3E8FF]/40` without dark classes (`AdminReports.tsx:850`, `AdminStudentsPage.tsx:259`, `FacultyPage.tsx:267`, `HodsList.tsx:723`).
- **Stale PWA Manifest Theme (`public/manifest.webmanifest:9-10`):** Still uses legacy `#4f46e5` Indigo instead of Amethyst `#7038A5`.
- **Print CSS (`src/index.css:240-291`) Critical Print Bugs:**
  1. Printing in Dark Mode omits resetting `dark:text-[#F8F4FF]`/`dark:text-[#C8B6E2]` outside `<td>`/`<th>`, producing near-white titles/badges on white paper.
  2. Global `button { display: none !important; }` hides sortable `<th>` buttons in `InstituteSessionsPage.tsx:767-791`, **erasing 5 column headers when printed**.
  3. Non-form filter `<div>` toolbars & `<Link>` buttons lack `.no-print` in `ActivityListPage.tsx`, `FacultyDefaultersPage.tsx`, `FacultyPracticalsPage.tsx`, `HodFacultyReportsPage.tsx`, `HodStudentReportsPage.tsx`, `LabReportsPage.tsx`, and `TimetableViewsPage.tsx`.
- **Native `<dialog>` Bugs (`src/components/ui/ModalDialog.tsx`):**
  1. Outside-click bounding box check (`L50-69`) closes the modal when interacting with native `<select>` popups inside `BranchesPage` / `HodsList` that extend beyond dialog edges.
  2. Uses `<h1>` (`L90`) inside dialog instead of `<h2>`, duplicating page landmarks.

---

## 4. Backend & Business Logic Audit

1. **Login Error Wipe Race (`src/pages/Login.tsx:168-238`, `src/context/AuthContext.tsx:233-236`):** `signInWithPassword` fires `onAuthStateChange('SIGNED_IN')` synchronously, setting `loading = true` in `AuthContext` and unmounting `<Login />` (`App.tsx:63`) **before** `Login.tsx` finishes checking `account_status === 'DISABLED'` or restoring an Admin session during `UserCreate`/`HodForm`/`HodFacultyForm` `signUp()` fallback.
2. **Edge Function HTTP Error Swallowing (`HodsList.tsx:198-217`, `HodForm.tsx:163-190`):** `@supabase/supabase-js` sets `data = null` whenever `functions.invoke` catches a non-2xx HTTP status (`FunctionsHttpError`). Both callers read `(fnData as { error?: string })?.error` instead of parsing `fnErr.context.json()`, hiding real 400/403/409 server validation messages behind generic fallback text.
3. **Edge Function Non-Atomic Reassignment & Unchecked Status Updates (`supabase/functions/admin-hod-manager/index.ts`):**
   - `create_hod` (`L190-288`) unassigns the outgoing active HOD (`L197-227`) *before* `hods.insert()` (`L244`) succeeds; on failure (`L284`), only `auth.admin.deleteUser` rolls back, leaving the branch orphaned with no HOD.
   - `set_hod_status` (`L337-402`) updates `auth.admin.updateUserById` (`ban_duration`) first, ignores errors on `profiles.update`, `hod_branch_assignments.insert` (no `ON CONFLICT` / duplicate protection at `L386`), and `hod_audit_logs.insert`, and fails to ban `auth.users` when legacy `hods.user_id` is `null`.
   - Password rules (`index.ts:22-30`) mismatch `validateStrongPassword` (`security.ts:41-100`: allows whitespace, common weak passwords, email substrings).
4. **Pre-020 DB Compatibility Failures:**
   - `isMissingColumnError` (`adminHelpers.ts:220-224`) does not match PostgREST's `PGRST204` (`schema cache`) error code.
   - `InstituteSessionsPage.tsx:133,141,149` and `AdminReports.tsx:140,147` select `academic_level, branch_id` unconditionally without a schema-fallback path.
5. **Admin Module User & Faculty Desynchronization:**
   - `FacultyPage.tsx` creates/deletes `public.faculty` rows without provisioning/updating/disabling `auth.users` or `profiles`. Setting `faculty.account_status = 'INACTIVE'` has zero auth effect.
   - `UsersList.tsx:41` & `HodFacultyPage.tsx:193` delete from `profiles` without deleting `auth.users`; `UserEdit.tsx:83` updates `profiles.email` without updating `auth.users` or `hods`/`faculty`/`students` (breaking email-linked RLS `current_faculty_id()` / `current_student_id()`).
   - `AdminCrudList.tsx` (`ClassroomsPage` & `LabsPage`) hard-deletes labs cleanly cascading `lab_status_logs` and omits `014`/`020` columns (`department`, `branch_id`, `status`, `lab_code`, `building_floor`).
6. **Practical & Attendance Business Logic Flaws:**
   - **No Absent Tracking for Practicals:** `practical_attendance` rows are only inserted when a student submits (`StudentPracticalsPage.tsx:123-129`, `status: 'PRESENT'`); neither Faculty nor HOD can mark absent. Non-atomic submission (`L113-130`) strands students if `practical_submissions` succeeds and `practical_attendance` fails.
   - **`FacultyPracticalsPage.tsx:122-131`:** Grading allows `marks_obtained > max_marks` on `onBlur`.
   - **`FacultyAdjustmentPage.tsx:63-71` & `TimetableManagePage.tsx`:** Substituting faculty alters master `timetables.faculty_id` with no date scope, no overlap check, and **replacement faculty cannot mark attendance** (`FacultyAttendancePage` reads `subject_allocations`, not `timetables`).
   - **`AdminDashboard.tsx` & `InstituteSessionsPage.tsx` Session Matching Bugs:** Omit `session_status` (making `CANCELLED` dead code in `InstituteSessionsPage`) and omit `year`/`branch_id`/`academic_level` when matching today's timetable vs logged theory sessions; `AdminDashboard.tsx:98,106` also omits `academic_level, branch_id` so shared branch `todayBranchSessions` always show `0`.
   - **Timezone Shift Bugs (`UTC` vs `Local`):** `FacultyAttendancePage.tsx:19-31,46,58`, `LabStatusPage.tsx:87`, `LabReportsPage.tsx:88-90`, and `ActivityListPage.tsx:11-16` mix `toISOString().slice(0,10)` (UTC) with local times/dates.
   - **Non-Deterministic `campus_settings` Reads & Geofence Null-Island Fallback:** `geofence.ts:51`, `CampusSettingsPage.tsx:29`, `adminHelpers.ts:382`, `HodDashboard.tsx:428`, `014:328` query `limit(1)` without `.order()`; `geofence.ts:59` turns `""` env var into `0` (`lat=0, lng=0`).
   - **Schema/Status Mismatches:** `LabReportsPage.tsx:242-244` tests `'AVAILABLE'`/`'OCCUPIED'` (DB only allows `'OPERATIONAL' | 'MAINTENANCE' | 'CLOSED'`).
   - **Client Data Aggregation Overhead & 200-Row Hard Cap:** `AdminStudentsPage.tsx:404` slices at 200 rows; `HodSubjectsPage.tsx:120` blocks Sem 1 vs Sem 2 reuse; `HodReportFormatsPage.tsx:81-88` breaks on first multi-cell row instead of last header row; `PdfPrintButtons` CSV/Excel/PDF/XLSX helpers lack universal header sanitization & overlap checks (`pdfExport.ts:53`).

---

## 5. Database Audit

### 5.1 Migration Ordering, Conflicting Definitions & `complete_schema.sql` Drift
- **`complete_schema.sql` is incomplete & contradictory:** Claims to consolidate `001`–`011`, mixes `012`/`013`/`016`/`017`, yet **omits `014`**, **`015`/`016` student & update policies**, and **all of `018`–`020`** (`on_auth_user_created`, `branches`, `hod_branch_assignments`, `is_account_active()`, `attendance_threshold`, `session_status`). Running `complete_schema.sql` alone leaves students unable to read `theory_attendance_records`.
- **`seating_allocations` Deadlock (`017:34,205`):** Drops all policies and enables RLS with **zero** replacement policies.
- **Policy Reversion in `017`:** Overwrote hardened attendance (`009`), classroom/lab (`014`), faculty content ownership, and HOD branch isolation (`011`) on `subject_allocations`, `class_allocations`, `timetables`, `practicals`, `assignments`, `notes`, `announcements`, `activities`, and `theory_attendance_*`.
- **`handle_new_user()` Conflict (`020:675-716`):** Crashes on `faculty_email_key` when Auth user is created for an Admin pre-created `faculty` row (because `faculty.id` is random UUID vs `auth.users.id`), and crashes on unrecognized role metadata strings.

### 5.2 Missing Foreign Keys, Constraints & Indexes
- **Missing Auth FK:** `public.profiles.id` has **no** `REFERENCES auth.users(id) ON DELETE CASCADE` (`001:7`).
- **Decoupled Emails Instead of `user_id` FK:** `hods.email`, `faculty.email`, and `students.email` (nullable, **not unique**, unindexed!) link via `lower(trim(email))`. Email edits desync ownership; duplicate student emails break `.maybeSingle()` (`PGRST116`).
- **Shared-Name Wing Collisions (`Computer`, `AIML`, `Civil`, `Mechanical`):**
  - `students` unique index `(roll_no, branch, semester)` (`002:63`), `class_subjects` unique index (`014:128`), `subject_allocations` unique index (`014:217`), and `theory_attendance_sessions` unique index (`008:7`) **all omit `academic_level` and `branch_id`**, causing Diploma Computer and Degree Computer records to collide or overwrite each other.
  - `020` omitted `branch_id`/`academic_level` from `class_allocations`, `seating_allocations`, `subjects`, `class_subjects`, `assignments`, `notes`, `announcements`, `activities`, and `lab_status_logs`.
- **Missing Integrity Constraints:** No `CHECK (end_time > start_time)` on `timetables` & sessions; no `CHECK (capacity > 0)` on `classrooms`/`labs`; no `CHECK (marks_obtained BETWEEN 0 AND max_marks)` on `practical_submissions`; no uniqueness on `class_allocations` & `lab_assistant_allocations`; no singleton lock / positive checks on `campus_settings`; `hods.email`/`faculty.email` `UNIQUE` constraints are case-sensitive.
- **Zero Attendance Sync Triggers:** Neither `theory_attendance_records` nor `review_attendance_correction` nor `practical_attendance` updates `students.attendance_percentage` / `students.is_defaulter`.
- **Missing Performance Indexes:** Missing `(lower(trim(email)))` expression indexes used on every RLS helper call; missing `student_id`, `faculty_id`, `(lab_id, updated_at desc)`, and announcement/correction composite indexes.

### 5.3 Storage & RLS Summary
- `storage_role_select` (`016:893-907`) grants global `SELECT` on `e-institute-files` to every authenticated role, undoing `012_storage_rls_hardening.sql`.
- `020`'s `active_account_only_restrictive` policy protects 34 `public` tables, **not** `storage.objects`. `is_faculty()`, `is_student()`, `is_lab_assistant()`, `is_activity_coordinator()`, and `is_timetable_coordinator()` (`017:83-131`) do not check `is_account_active()`.

---

## 6. Security Report

### Critical Vulnerabilities (P0)
1. **Self-Privilege Escalation to `ADMIN` via `user_metadata`:** `public.is_admin()` (`020:386`, `017:51`) checks `auth.jwt()->'user_metadata'->>'role' = 'ADMIN'`. Because Supabase allows users to update `user_metadata` via `supabase.auth.updateUser({ data: { role: 'ADMIN' } })`, any signed-in user can gain full database `ADMIN` access and call `admin_*` RPCs.
2. **Self-Signup Escalation in `handle_new_user()` (`018`/`019`/`020:686`):** Trigger trusts `new.raw_user_meta_data->>'role'` when creating `profiles` — if Supabase open signup is enabled, anyone signing up with `{ role: 'ADMIN' }` receives an `ADMIN` profile.
3. **Institute-Wide Student Data & Private Submission File Exposure:**
   - `017:401-403` (`theory_records_select_authenticated`) lets any student query all students' attendance records.
   - `016:893-907` (`storage_role_select`) lets any student download every object in `e-institute-files`, including peer homework/practical submissions and faculty-only course files.
4. **Cross-Branch HOD Profile Manipulation (`019:11-21`):** `hod_manage_staff_profiles` allows an HOD of any branch to modify/disable (`account_status='DISABLED'`) or delete ANY `FACULTY` / `LAB_ASSISTANT` profile institute-wide.
5. **Student Self-Grading & Tampering (`016:595-602, 782-789`):** `student_update_own_practical_submissions` has no column guard or `status != 'EVALUATED'` restriction, permitting students to overwrite their own `marks_obtained` and `status`.
6. **Stored XSS via HTML Exports:**
   - `ActivityListPage.tsx:122-158` builds raw HTML strings with unescaped DB fields (`title`, `speaker_name`, `guest_details`) and `<img src>`.
   - `HodReportFormatsPage.tsx:94-96` & `reportGenerator.ts:77-99` store and emit raw uploaded `.html` templates verbatim (`text/html`).

### High-Risk Issues (P1)
1. **Cross-Wing Diploma/Degree HOD Isolation Bypass & Cross-Department Bugs:** `hods`, `classrooms`, `labs`, `timetables`, `subject_allocations`, `class_allocations`, `practicals`, `attendance_correction_requests` rely on text matching or global `is_admin_or_hod()`, plus `HodFacultyList` (`L113-128`) exposes other departments' lab assistants to edit/delete.
2. **Client-Side Only Geofencing (`geofence.ts`, `StudentEventsPage.tsx`) & Exposed Coordinates (`016:479`):** Coordinates read publicly via RLS and verified only in browser JS with zero server trigger/RLS checks; `016:475` also lets any HOD alter institute `campus_settings`.
3. **Faculty Can Read All Institute Students & Edit/Delete Other Faculty Content:** `students_faculty_select` (`017:295`) and `practicals/assignments/notes/announcements_faculty_all` (`017:408-424` lacking `faculty_id` ownership check).
4. **HOD Can Read Faculty/Disabled Lockout & Signup Session Hijack Gaps:** `UserCreate.tsx` & `HodForm.tsx` client `signUp` fallback swaps the live Admin browser session synchronously, risking half-created accounts or trapped sessions if email confirm is on; `017:357` leaks `theory_attendance_sessions.faculty_lat`/`faculty_lng` to all authenticated users; disabling non-HOD accounts leaves `storage.objects` & `is_faculty()`/`is_student()` active until token expiration unless banned in Auth.

### Medium-Risk Issues (P2)
1. **Spreadsheet Formula Injection:** 5 direct `XLSX.writeFile` exports (`FacultyAttendancePage.tsx`, `FacultyPracticalsPage.tsx` x2, `FacultyDefaultersPage.tsx`, `ActivityListPage.tsx`), `exportUtils.ts` header/title cells, and `sanitizeSpreadsheetCell` (`security.ts:200`, misses leading whitespace `" =1+1"`) expose Excel CSV/XLSX formula injection.
2. **Vulnerable `xlsx@^0.18.5` Dependency (`package.json:22`)** + client-only extension check without MIME/magic-byte verification or RLS extension checks (`016:880-891`).
3. **Client-Only Auth Rate Limiting & Math CAPTCHA (`security.ts:364-523`):** Exposed static salt (`RL_SALT = 'EINSTITUTE_RL_GUARD_2026'`), `localStorage` reset/DoS via shared `'global'` key, and browser-verified math challenge are trivial to bypass directly via Supabase Auth REST API.
4. **Raw Error Messages & Wildcard CORS:** 64 places bypass `sanitizeErrorMessage(...)`; Edge Function (`index.ts:9,178,286,341,351`) uses `Access-Control-Allow-Origin: '*'` and returns raw DB messages.
5. **Missing Self-Edit/Current-Password Protections:** `UserEdit.tsx` allows Admin self-demotion; `ChangePasswordPage.tsx` does not verify current password; `admin-hod-manager/index.ts:313` skips self-disable check if `hods.user_id` is `null`; `018` stores hardcoded admin test password in git-tracked SQL.

### Low-Risk Issues (P3)
1. **Token / Session Guards:** `isSessionTokenValid` (`security.ts:323-332`) passes sessions with `expires_at === undefined`; `AuthContext.tsx:180-189` relies on local cache if `getUser()` returns null without matching `isAuthRejectionError`; `isSafeStorageOrHttpUrl` allows arbitrary `https://` URLs.
2. **Orphan Storage Objects:** Deleting assignments, notes, course files, and activities never cleans up objects in `e-institute-files`; deleting `profiles` (`UsersList` / `HodFacultyPage`) orphans `auth.users`.

---

## 7. Performance Report

- **Excessive Initial Eager JS Payload (~2.02 MiB Raw / ~573 KiB Gzip):**  
  Verified in `dist/index.html:19-24` and `dist/assets/*`:
  - `src/App.tsx:5-58` statically imports **all 38 pages** with zero `React.lazy()` / dynamic code splitting -> `index-CwYEaIir.js` is `554.6 KB` (`114.0 KB` gzip).
  - `vendor-pdf` (`658.4 KB` / `199.2 KB` gzip, including unused `html2canvas` 3.38 MB & async `canvg` 150.9 KB) and `vendor-xlsx` (`424.7 KB` / `141.8 KB` gzip, statically imported in 8 files) are modulepreloaded on initial `/` and `/login` visits even for Students and Guests.
- **Broken `vite.config.ts` Chunking (`vite.config.ts:16-24`):** `id.includes('react')` matches `'lucide-react'` before `id.includes('lucide-react')`, collapsing icons into `vendor-react` (`185.1 KB`) and leaving `vendor-icons` dead code.
- **Unused Runtime `dependencies` in `package.json`:** `@babel/core@^8.1.4`, `@babel/preset-env@^8.1.4`, and `sucrase@^3.32.0` sit in runtime `dependencies` despite zero imports, pulling Node engine constraints (`>=22.18/24.11`) and duplicate nested packages.
- **Database Scalability & Browser Memory Risks:**
  - 18+ queries across HOD, Faculty, Student, Admin, Lab, and Timetable pages omit `.range()` pagination and silently truncate at PostgREST's 1,000-row cap (notably `FacultyAttendancePage.tsx:100` selects unfiltered `theory_attendance_records`).
  - `AdminDashboard`, `AdminReports`, `InstituteSessionsPage`, and `HodDashboard` download whole tables client-side for JS aggregation instead of SQL aggregation views/RPCs (`014`'s `get_hod_dashboard_summary` & `get_hod_defaulter_report` sit unused); `AdminReports` pagination queries omit `.order('id')` tie-breakers.
  - RLS helpers (`is_admin()`, `hod_matches_branch_scope()`, `current_faculty_id()`, `current_student_id()`) execute unindexed `lower(trim(email))` / `lower(trim(branch))` scans per policy evaluation.
- **Rendering & Network Wastes:**
  - Dual Google Font request in `index.html:18` loads unused `Inter`; `src/index.css:53,65` `background-attachment: fixed` hurts mobile scroll FPS; `AdminDashboard.tsx:73` calls `getCurrentHHMM()` per render invalidating `metrics` memo on parent updates; 10 pages put dropdown values into `useCallback` fetch dependencies; `ModalDialog` renders heavy DOM even when closed (`open={false}`).
  - **Dead Code & Duplication Footprint:** 6 unused imports (`tsc --noUnusedLocals`), 13 unused exported symbols, 18 unused Tailwind `brand.*` tokens + 14 unused CSS vars + 6 dead legacy `!important` selectors, `39` hand-rolled headers bypassing `PageHeader`, `64` raw `err.message` displays bypassing `sanitizeErrorMessage`, and duplicated `fetchAllPages`/`timesOverlap`/`triggerDownload`/`ROLE_REDIRECTS`/`signUp` helpers.

---

## 8. Missing Features & Cross-Module Disconnects

*(Note: QR-based attendance is intentionally excluded per project requirements.)*

### Role-Wise Missing & Incomplete Requirements
- **ADMIN:** User password reset & Auth-synchronized user/faculty provisioning + delete; Student Add/Edit/Excel management view; `CampusSettingsPage` UI for `attendance_threshold` + non-singleton lock; Classrooms & Labs branch/status/code management; Notification inbox & global search; cross-module sync when renaming/deactivating a branch.
- **HOD:** Consistent `branch_id` + `academic_level` awareness across all 13 HOD pages (`HodDashboard` through `HodReportFormatsPage`); live record-based `HodStudentReportsPage` with functioning `Week`/`Month`/`Semester` breakdown; `Classrooms`/`Labs`/`Subjects`/`Allocations`/`Timetable` department filters + `subjects`/`class_subjects` (`014`) adoption; HOD Profile/Settings page; safe soft-deactivation of faculty/subjects instead of destructive hard deletes.
- **FACULTY:** Attendance edit/self-correction request visibility for past lectures; ability to mark absent or grade max-capped `practical_attendance` & `assignment_submissions`; direct "Mark Attendance" launch from `FacultyDashboard` timetable slots + support for substitute lectures assigned in `FacultyAdjustmentPage`; `course_files` sharing visibility; per-branch defaulter list using `campus_settings.attendance_threshold`.
- **STUDENT:** Personal weekly **Timetable** view; subject-wise & date-wise **Attendance History** view (computed from real `theory_attendance_records`, not static `students.attendance_percentage`); read-only **Course Files / Teaching Plan** viewer (`course_files`); defaulter activity submission/completion workflow; submitted assignment/practical file download confirmation.
- **COORDINATORS & LAB ASSISTANT:** Timetable year/level conflict validation & substitute attendance integration; Activity coordinator event editing, `target_branch`/`target_class` selection, and `event_attendance` / `event_feedback` reports; functional `DAY/WEEK/MONTH/SEM` grouping in `LabReportsPage` and accurate lab status enums (`OPERATIONAL`/`MAINTENANCE`/`CLOSED`).
- **PARENT (`PARENT` Role):** Currently completely missing (`student_parents` link table, read-only attendance/grades dashboard) or else should be removed cleanly from `Role` enums & dropdowns if out of scope.

### Key Broken Cross-Module Connections
1. **Branch (`branches.id`, `academic_level`) <-> Faculty / Students / HOD / Timetable / Sessions / Attendance:** Only Admin pages use `branch_id` & `academic_level`; HOD, Faculty, Student, and Timetable pages write `null`, causing Diploma vs. Degree Computer collision and `AdminDashboard` showing `0` today sessions for shared branches.
2. **Sessions (`theory_attendance_records` / `practical_attendance`) <-> Student Standing (`students.attendance_percentage`, `is_defaulter`):** Completely disconnected (no DB trigger or RPC update).
3. **Substitute Timetable (`FacultyAdjustmentPage` -> `timetables.faculty_id`) <-> Attendance Marking (`FacultyAttendancePage` -> `subject_allocations`):** Replacement faculty cannot take attendance; `theory_attendance_sessions` has no `timetable_id` FK.
4. **Master Subjects (`014` `subjects` / `class_subjects`) <-> `HodSubjectsPage` / `subject_allocations`:** Unconnected in frontend.
5. **Auth Accounts (`auth.users`) <-> `profiles` <-> `faculty` / `students` / `hods`:** Decoupled UUIDs (`faculty`/`students` use random UUIDs + email matching rather than `user_id` FK to `profiles.id` -> `auth.users.id`), causing orphans and Auth/DB mismatch.

---

## 9. Unnecessary Features & Dead Assets

1. **Empty `PARENT` Role Boilerplate (`AuthContext`, `ProtectedRoute`, `Layout`, `UserCreate`, `UserEdit`, `Dashboard.tsx`, `complete_schema.sql`):** Appears in role pickers and DB constraints with zero backend relationships or pages, confusing admins creating accounts.
2. **Unconnected Schema & Dead Database RPCs (`014`):** `subjects`, `class_subjects`, `get_hod_defaulter_report()`, and `get_hod_dashboard_summary()` exist in migrations without any frontend caller (meanwhile `HodDashboard` & `AdminReports` download entire tables to compute analytics in JS).
3. **No-Op UI Controls:** `Period` selector in `HodStudentReportsPage.tsx` (`Class|Semester|Week|Month` doesn't aggregate data) and `Mode` selector in `LabReportsPage.tsx` (`DAY_WISE|WEEK_WISE|...` doesn't group logs).
4. **Unused Dependencies & Toolchain Artifacts:** `@babel/core@^8.1.4`, `@babel/preset-env@^8.1.4`, `sucrase@^3.32.0`, broken `preinstall` hook pointing to missing `.git/hooks/code-guardian/...`, and non-functional `vendor-icons` `manualChunks` rule in `vite.config.ts`.
5. **Unused Design/Code Artifacts:** 18 `brand.*` Tailwind tokens, 14 `--amethyst-*`/`--ink-*` CSS variables, 6 legacy `.text-[#A8BCB5]`/`#718780`/`#FF6464` overrides in `src/index.css`, `report-formats/` storage folder policy in `016`, `Dashboard.tsx` fallback pending-role state, and duplicate utility functions across `adminHelpers.ts`, `HodDashboard.tsx`, `reportGenerator.ts`, and `exportUtils.ts`.

---

## 10. Data & Configuration Requirements

> **Security Note:** Zero `.env` or secret values are exposed in this report.

1. **Environment Variables (`.env` / Hosting Platform):**
   - **Verified present in `.env`:** `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`.
   - **Optional fallbacks referenced (`geofence.ts`):** `VITE_CAMPUS_LAT`, `VITE_CAMPUS_LNG`, `VITE_CAMPUS_RADIUS_M` (currently unset in `.env`; ensure empty strings are never set or `geofence.ts` must avoid `Number("") === 0`).
2. **Database Execution & Migration Reconciliation (Supabase SQL Editor):**
   - Execute [020_institute_admin_system.sql](file:///G:/E-INSTITUTE/supabase/migrations/020_institute_admin_system.sql) (currently **pending**).
   - **Required Follow-up SQL Fixes (P0/P1):** Remove `user_metadata` trust from `is_admin()`; remove `raw_user_meta_data->>'role'` escalation from `handle_new_user()`; recreate `seating_allocations` policies wiped out by `017`; replace `017` open `USING (auth.uid() IS NOT NULL)` `SELECT` policies (`theory_attendance_records`, `hods`, `faculty`, `theory_attendance_sessions`, `announcements`) and `016` open `storage_role_select` (`012`-style scoping + active account checks); constrain `019` `hod_manage_staff_profiles` by branch; block student update of `practical_submissions.marks_obtained`/`status` & `defaulter_activities.status`; add `students.attendance_percentage` sync trigger & unique/level-scoped constraints; seed singleton `campus_settings` row; rebuild `complete_schema.sql` cleanly; add test seed script separating development accounts from production (`018` password rotation required before go-live).
3. **Supabase Edge Functions & Server Secrets:**
   - Deploy `supabase/functions/admin-hod-manager/index.ts` (`supabase functions deploy admin-hod-manager`) with built-in server secrets `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`.
   - Restrict `Access-Control-Allow-Origin` in `admin-hod-manager/index.ts` from `'*'` to configured app origin(s) via Edge Function secret (e.g. `ALLOWED_ORIGIN`).
4. **Supabase Authentication Settings (Dashboard -> Authentication):**
   - Restrict/disable public client `Signups` if all institutional accounts are provisioned by Admin/HOD, OR keep server-side Turnstile/hCaptcha + strict `handle_new_user()` defaulting every public signup safely to `'STUDENT'` (never trusting metadata `ADMIN`/`HOD`).
   - Enable Supabase Auth rate limiting, leaked-password protection, and appropriate JWT expiry.
   - Ensure Email Confirmations setting aligns with Admin/HOD provisioning workflow (Edge Function sets `email_confirm: true` cleanly).
5. **Supabase Storage Bucket (`e-institute-files`):**
   - Verify bucket `e-institute-files` remains **Private (`public = false`)**, set bucket `file_size_limit` (`10MB`) and `allowed_mime_types` server-side in Supabase Dashboard/SQL so `.html`/`.svg`/`.js` cannot be uploaded via raw API.
6. **PWA Service Worker & Manifest (`public/manifest.webmanifest`, `public/sw.js`):**
   - Update `public/manifest.webmanifest` theme/background colors to Amethyst (`#7038A5` / `#FAF8FD`); bump `CACHE_NAME` in `public/sw.js` on releases (`stale-while-revalidate` cleanup).

---

## 11. Testing Results

### 11.1 Automated Static, Security & Build Checks Executed

| Test / Check Name | Command / Tool | Role / Scope | Expected Result | Actual Result | Status | Evidence |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **TypeScript Type Check** | `.\node_modules\.bin\tsc.cmd --noEmit` (`task-3693`) | Entire `src/` codebase (`tsconfig.json`) | Exit code `0`, 0 errors | Exited with code `0`, 0 errors | **PASS** | `task-3693` tool output (`2026-12-01`) |
| **Production Bundle Build** | `.\node_modules\.bin\vite.cmd build` (`task-3693`) | Full Vite bundle + Rollup chunks | Exit code `0`, clean `dist/` output | Exited with code `0`; `2704` modules transformed in `14.02s`; `dist/assets/*` emitted (`index` 554.6 KB, `vendor-pdf` 658.4 KB, `vendor-xlsx` 424.7 KB) | **PASS (with performance bloat findings)** | `task-3693` tool output (`dist/assets/*`) |
| **Strict Unused Symbol Audit** | In-memory `tsc --noEmit --noUnusedLocals --noUnusedParameters` | Unused imports/locals across `src/` | Flag dead imports/locals without altering config | Identified **6 unused imports** (`AdminCrudForm`, `ErrorBoundary`, `AdminReports`, `FacultyPage`, `FacultyDashboard`, `StudentDashboard`) | **PASS (Audit Finding)** | Auditor 5 report (`981f64cf`) |
| **Frontend Secret Scan** | `Select-String "SERVICE_ROLE\|service_role\|Amrit@Admin"` on `src/` | Client JS source | Zero matches for service-role keys or admin seed passwords | 0 matches found (`Command exited with code 0`, no output) | **PASS** | PowerShell grep verification |
| **Env Configuration Inspection** | Keys-only inspect of `.env` | Environment setup | Required `VITE_SUPABASE_*` keys present | `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` configured | **PASS** | PowerShell keys output |
| **Unit / Integration / Lint Suite** | Checked `package.json` scripts (`dev`, `build`, `preview`) | Automated test coverage | Automated unit, integration & lint checks present | Zero `test`, `vitest`, `playwright`, or `eslint` configuration exists | **FAIL (Missing)** | `package.json:5-10` |

### 11.2 Live End-to-End, Browser Responsive, Role Isolation & Scenario Tests (Phase 2, 3, 9)

> **Blocker Evidence:** Live browser tests via Chrome DevTools MCP (`9a7394d4`, `eabb46df`) and `Test-Path "$env:LOCALAPPDATA\Google\Chrome\User Data\DevToolsActivePort"` returned `False` (`ENOENT: DevToolsActivePort not found`), and `Get-Command supabase` confirmed Supabase CLI is unavailable (`020_institute_admin_system.sql` & `admin-hod-manager` are pending manual deployment). Per strict audit accuracy rules, all interactive browser and live DB scenario executions below are recorded honestly as **BLOCKED** alongside verified code-level blockers discovered during static audit.

| Scenario / Workflow Test | Role(s) | Expected Result | Actual Runtime Status | Status | Code-Level Pre-Condition / Finding |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Admin Login & Redirect (`/login` -> `/admin`)** | `ADMIN` | Signs in after challenge; lands on `/admin` | Chrome unreachable (`DevToolsActivePort` missing) | **BLOCKED** | Protected cleanly by `ProtectedRoute`; `AuthContext` unmount race affects failed/disabled states (`Login.tsx:168`). |
| **1. Admin Creates Branch (`DIPLOMA`/`DEGREE`)** | `ADMIN` | Branch created cleanly in `branches` | Pending `020` execution & Chrome debug port | **BLOCKED** | Requires `020` SQL run first (`BranchesPage.tsx`). |
| **2–3. Admin Assigns HOD & Sets Password -> HOD Logs In** | `ADMIN`, `HOD` | HOD created securely, changes temp password, logs into `/hod` | Pending `020`, Edge Function deploy & Chrome | **BLOCKED** | Fails on `020`-missing DB; client fallback lacks rollback on RPC conflict & doesn't surface `FunctionsHttpError` text. |
| **4. HOD Manages Dept Info (Students/Faculty/Labs/Allocations)** | `HOD` | Dept-isolated CRUD without leakage | Chrome/Supabase blocked | **BLOCKED** (Static **FAIL** on Seating) | `seating_allocations` in `HodAllocationsPage` is RLS-deadlocked (`017:34`); `HodFacultyList` exposes other depts' lab assistants (`L113-128`). |
| **5–7. Admin Faculty, Subject Allocations, Students -> Branch Link** | `ADMIN`, `HOD` | Unique faculty & students separated cleanly across Diploma vs Degree | Chrome/Supabase blocked | **BLOCKED** (Static **GAP**) | Diploma Computer vs Degree Computer collide in `Hod*`/`Faculty*`/`Student*` pages (omitting `branch_id`/`academic_level`). |
| **8–10. Faculty Theory/Practical Session + Attendance** | `FACULTY`, `STUDENT` | Attendance recorded; student percentage updates; outside-campus blocked | Chrome/Supabase blocked | **BLOCKED** (Static **FAIL** on Sync/Security) | Records save, **but** geofence is client-only (`geofence.ts`), practical absentees never recorded, and `students.attendance_percentage` never updates (`0` DB triggers). |
| **11–13. HOD/Admin Monitoring & Print/PDF/Excel/CSV Reports** | `HOD`, `ADMIN` | Accurate metrics & clean formatted exports | Chrome/Supabase blocked | **BLOCKED** (Static **DEFECTS**) | `AdminDashboard` omits `academic_level, branch_id` on sessions; Dark Mode & `<button>` table headers break Print CSS (`index.css:248`). |
| **14–16. Admin Disables HOD -> HOD Blocked -> Admin Re-enables** | `ADMIN`, `HOD` | Disabled HOD blocked across UI + DB API; historical data preserved; re-enabled cleanly | Pending `020`, Edge deploy & Chrome | **BLOCKED** (Static **GAP**) | `020` `is_account_active()` + `RESTRICTIVE` RLS covers tables once applied, **not** `storage.objects`; disabled user sees wiped error on `/login` (`Login.tsx:168`). |
| **Cross-Branch HOD & Cross-Role Isolation Checks** | `HOD`, `FACULTY`, `STUDENT` | Zero cross-branch or cross-student reads/writes | Verified via static SQL/RLS audit | **FAIL (Static Security Audit)** | Verified in SQL: `is_admin()` (`user_metadata`), `019 hod_manage_staff_profiles`, `017` `auth.uid() IS NOT NULL` `theory_attendance_records`, `016` `storage_role_select`, `016` `student_update_own_practical_submissions`. |
| **Responsive (`1920`..`360`) & Light/Dark Theme Checks** | UI / Visual | Zero overflow, contrast >= AA across views | Chrome unreachable | **BLOCKED (Visual)** / **FAIL (CSS Audit)** | Static CSS/build audit proved `bg-white/92` ungenerated, dark contrast fails on 15+ elements, `HodNotificationPopover` `640-1023px` left clip, `AdminReports` `lg:grid-cols-8` crushed dates. |

---

## 12. Prioritized Action Plan

### P0 — Critical (Must Fix Before Production)

| ID | Problem | Affected Module | Why It Matters | Recommended Solution | Target Files / DB Objects | Dependencies |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **P0-1** | `is_admin()` & `handle_new_user()` trust client-modifiable `user_metadata.role` | Core Auth / DB RLS | Any user can self-elevate to full DB `ADMIN` via `auth.updateUser` | Remove `user_metadata` check from `is_admin()`; hardcode public `handle_new_user()` role to `'STUDENT'` (Admin/HOD provisioning must write `profiles.role` explicitly via Edge Function / `is_admin()` RPC); keep Admin seeding out of trigger metadata. | `supabase/migrations/020_institute_admin_system.sql`, new migration `021`, `complete_schema.sql` | Apply before production |
| **P0-2** | Open RLS on `theory_attendance_records`, `storage.objects` (`e-institute-files`), `hods`, `faculty`, `sessions` | Student, Faculty, HOD, Storage | Any student can read all students' attendance & download peers' private submissions / faculty files (`016`/`017` overwrote `012`) | Restore `012`-style owner/class-scoped storage RLS + `is_account_active()` check; replace `017`'s `auth.uid() IS NOT NULL` on `theory_attendance_records` with `student_select_own_theory_records`, scope `students_faculty_select`, strip `faculty_lat/lng` via view/RLS, restrict `announcements` by `is_published`. | New SQL migration `021` + `016`/`017`/`012` reconciliation | Test with all 7 role accounts |
| **P0-3** | `019 hod_manage_staff_profiles` & `016 student_update_own_practical_submissions` privilege leaks | HOD Staff Mgmt & Student Submissions | Any HOD can disable/delete other branches' staff profiles; students can self-edit `marks_obtained` & `status='EVALUATED'` | Scope `hod_manage_staff_profiles` by `hod_matches_branch_scope()` on linked faculty department; add `BEFORE UPDATE` trigger or restrictive RLS blocking students from modifying `marks_obtained`/`status` on `practical_submissions` & `defaulter_activities`. | `019`, `016` -> fix in `021` | None |
| **P0-4** | `seating_allocations` has zero RLS policies (`017` drop bug) | `HodAllocationsPage`, Admin | Table is 100% inaccessible; crashes `HodAllocationsPage` entire `loadAll()` | Recreate `admin_all_seating_allocations` + `hod_branch_seating_allocations` (scoped by faculty `hod_matches_branch_scope`) + prevent single failing tab from aborting `HodAllocationsPage`. | `021` SQL + `src/pages/hod/HodAllocationsPage.tsx` | None |
| **P0-5** | Stored XSS in HTML exports & raw `.html` template uploads | Activity Reports, HOD Report Formats | Uploaded/saved `<script>` payloads execute in users' browsers upon download | Escape all fields and sanitize URLs via `escapeHtml()` & `isSafeStorageOrHttpUrl()` in `ActivityListPage.handleGenerateHtmlReport`; reject raw HTML script/event payloads or sanitize with strict DOMPurify / retire raw HTML upload in `HodReportFormatsPage` + `reportGenerator.ts`. | `src/pages/activity/ActivityListPage.tsx`, `src/pages/hod/HodReportFormatsPage.tsx`, `src/lib/reportGenerator.ts` | Optionally add `dompurify` |
| **P0-6** | Diploma vs Degree (`Computer`/`AIML`/`Civil`/`Mechanical`) cross-leakage & unique index collisions | Database, HOD, Faculty, Student, Timetable | Shared branch names leak across wings and `students`/`class_subjects` unique indexes overwrite/fail | Execute `020`; expand `hod_matches_branch_scope()` to `timetables`, `subject_allocations`, `class_allocations`, `practicals`, `classrooms`, `labs`, `corrections`, `practical_attendance`, `subjects`; add `academic_level`/`branch_id` to unique indexes & propagate selectors into HOD/Faculty/Student/Timetable forms. | `021` SQL + `hodHelpers.ts`, `facultyHelpers.ts`, `studentHelpers.ts`, HOD/Faculty/Timetable forms | `020` executed |
| **P0-7** | Pending Migration `020` & Edge Function deployment | Admin ERP, HOD Auth | `/admin/branches`, HOD provisioning, status toggle, audit history cannot run until deployed | Run `020` + security hotfix `021` in Supabase SQL Editor; deploy `admin-hod-manager`; fix `020` `handle_new_user()` `faculty_email_key` conflict + atomic rollback in Edge Function `replaceExisting`. | `supabase/migrations/020*`, `supabase/functions/admin-hod-manager/index.ts` | Supabase Dashboard / CLI |

### P1 — High (Core Functionality & Accuracy Gaps)

| ID | Problem | Affected Module | Why It Matters | Recommended Solution | Target Files / DB Objects | Dependencies |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **P1-1** | `students.attendance_percentage` & `is_defaulter` never sync with session attendance | Student Dashboard, Faculty Defaulters, HOD/Admin Reports | Students show `100%` regardless of absences | Add PostgreSQL trigger on `theory_attendance_records` (`INSERT/UPDATE/DELETE`) + dynamic threshold (`campus_settings.attendance_threshold`) recomputing `attendance_percentage` & `is_defaulter`, and update Student/Faculty/HOD report queries. | `021` SQL trigger + `StudentDashboard.tsx`, `FacultyDefaultersPage.tsx`, `HodStudentReportsPage.tsx`, `AdminReports.tsx` | None |
| **P1-2** | Client-only geofencing (`geofence.ts`) & `016:475` HOD write access to `campus_settings` | Attendance, Practicals, Campus Settings | GPS coordinates & campus settings can be bypassed or altered via REST API | Restrict `campus_settings` writes to `is_admin()` only + expose threshold UI in `CampusSettingsPage`; validate geofence coordinates/session time windows server-side via PostgreSQL `BEFORE INSERT` trigger or RPC. | `021` SQL + `CampusSettingsPage.tsx`, `FacultyAttendancePage.tsx`, `StudentPracticalsPage.tsx` | Campus lat/lng seeded |
| **P1-3** | Practical attendance never tracks absentees & submission isn't atomic | `FacultyPracticalsPage`, `StudentPracticalsPage`, `HodPracticalAttendancePage` | Absentees vanish from reports; student locked out on failed attendance insert; grading allows `marks > max_marks` | Wrap submission+attendance in an atomic RPC; add Faculty/HOD mark-absent / roster attendance view; enforce `0 <= marks_obtained <= max_marks` in UI & DB `CHECK` constraint. | `StudentPracticalsPage.tsx`, `FacultyPracticalsPage.tsx`, `HodPracticalAttendancePage.tsx`, `021` SQL | None |
| **P1-4** | `Login.tsx` error wipe race & `FunctionsHttpError` silent error swallowing | `Login.tsx`, `AuthContext.tsx`, `HodsList.tsx`, `HodForm.tsx` | Disabled users see blank remounted login instead of disabled message; HOD Edge Function errors hide real reason | Delay AuthContext session commit / check `account_status` cleanly before swapping routes, OR pass persistent `authError` in `AuthContext` state; parse `fnErr.context.json()` cleanly in `HodsList`/`HodForm`. | `AuthContext.tsx`, `Login.tsx`, `HodsList.tsx`, `HodForm.tsx` | None |
| **P1-5** | `HodFacultyList` stamps other branches' Lab Assistants as local; Admin `Users`/`Faculty` desync Auth | `HodFacultyPage`, `FacultyPage`, `UsersList`, `UserEdit`, `UserCreate` | HODs can view/delete other depts' Lab Assistants; Admin faculty edits/deletes don't sync `auth.users`/`profiles` | Scope `profiles` query via faculty dept join; unify staff & HOD provisioning through Edge Function with Auth-sync on update/delete; preserve Auth cascade/history cleanly. | `HodFacultyPage.tsx`, `FacultyPage.tsx`, `UsersList.tsx`, `UserEdit.tsx`, `admin-hod-manager/index.ts` | Edge Function deployed |
| **P1-6** | Pre-020 fallback misses `PGRST204`; `AdminDashboard` & `InstituteSessionsPage` miss columns & year checks | `adminHelpers.ts`, `AdminDashboard.tsx`, `InstituteSessionsPage.tsx` | Shared branches show `0` today sessions; pre-020 queries break; `CANCELLED` status never renders | Add `PGRST204` to `isMissingColumnError`; select `academic_level, branch_id, session_status`; match timetable vs sessions by `(branch_id/level, branch, year, sem, class, subject)`. | `adminHelpers.ts`, `AdminDashboard.tsx`, `InstituteSessionsPage.tsx` | None |
| **P1-7** | Timetable replacement breaks attendance (`FacultyAdjustmentPage` vs `FacultyAttendancePage`) | Timetable & Faculty Modules | Replacement faculty cannot record attendance for substituted class; no conflict checks | Add day/date conflict checks to `FacultyAdjustmentPage`, track replacement authorization/date so `FacultyAttendancePage` authorizes the substitute teacher for that slot, and add `year` to `TimetableManagePage` conflict check. | `FacultyAdjustmentPage.tsx`, `TimetableManagePage.tsx`, `FacultyAttendancePage.tsx`, `021` SQL | None |
| **P1-8** | Broken `bg-white/92` class + Dark Mode `text-[#7038A5]`/`#706483` AA contrast failures | `Home.tsx`, `Login.tsx`, Admin & Chart UI | Hero & login panels turn transparent in Light Mode; unreadable purple/muted text in Dark Mode | Replace `bg-white/92` with `bg-white/90` or `bg-white/95`; add `dark:text-*` overrides & dark skeleton backgrounds across all Admin/HOD components. | `Home.tsx`, `Login.tsx`, `Admin*`, `HodCharts.tsx`, `BranchesPage.tsx` | None |

### P2 — Medium (UX, Validation, Performance & Security Hardening)

| ID | Problem | Affected Module | Why It Matters | Recommended Solution | Target Files / DB Objects | Dependencies |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **P2-1** | Eager 2.02 MiB bundle, broken `lucide-react` chunk, unused `@babel/*` & `sucrase`, vulnerable `xlsx` | Build / Performance | Slow initial mobile loads, unnecessary Node constraints, SheetJS CVEs | Add `React.lazy()` routes in `src/App.tsx`; dynamic `import('xlsx')`/`import('jspdf')`; fix `vite.config.ts` `manualChunks` ordering; remove unused `@babel/core`, `@babel/preset-env`, `sucrase`, and broken `preinstall`; plan ExcelJS/CSV alternative or sanitize & harden `xlsx` usage. | `src/App.tsx`, `vite.config.ts`, `package.json`, `exportUtils.ts` | None |
| **P2-2** | PostgREST 1,000-row unpaginated queries across 18+ pages + missing indexes | HOD, Faculty, Student, Lab, Timetable | Silent data loss past 1,000 rows; duplicate Excel intra-sheet upserts fail (`21000`) | Reuse shared `fetchAllPages` + server aggregation RPCs; add `.order('id')` tie-breakers in `AdminReports`; paginate `AdminStudentsPage`; deduplicate Excel student batches; add missing SQL indexes. | `src/lib/*`, `src/pages/*`, `021` SQL | None |
| **P2-3** | Spreadsheet CSV/Excel formula injection on 5 direct exports & leading-space payloads | `Faculty*`, `ActivityListPage`, `security.ts`, `exportUtils.ts` | Opening exported CSV/XLSX in Excel can execute formula payloads (`=`, `+`, `-`, `@` or `" =..."`) | Route all exports through sanitized `exportUtils.ts` (sanitizing titles/filters/headers too) and trim leading whitespace check in `sanitizeSpreadsheetCell`. | `security.ts`, `exportUtils.ts`, `Faculty*`, `ActivityListPage.tsx` | None |
| **P2-4** | Print CSS breaks Dark Mode text & sortable headers + missing `.no-print` toolbars | `@media print` & 7 Report Pages | Dark Mode prints white text on white paper; `InstituteSessionsPage` hides 5 `<th>` labels on print; filter selects print | Add `.no-print` to filter toolbars & back links; use `<button class="print-keep">` or CSS `color: #000 !important` cleanly on headings/badges in `@media print`; update `AdminReports` `lg:grid-cols-8` to `lg:grid-cols-4`. | `src/index.css`, `AdminReports.tsx`, `InstituteSessionsPage.tsx`, report pages | None |
| **P2-5** | `HodNotificationPopover` `768px` off-screen clip & `ModalDialog` outside-click `<select>` bug | `HodNotificationPopover.tsx`, `ModalDialog.tsx` | Notification drawer clips off left screen; selecting `<select>` options inside modal can close dialog | Position popover cleanly from viewport on `<= lg:` and portal outside `.card-fintech` `backdrop-blur`; change `ModalDialog` outside-click check to `e.target === dialog` and `<h1>` -> `<h2>`. | `HodNotificationPopover.tsx`, `ModalDialog.tsx` | None |
| **P2-6** | Error sanitization leaks (64 raw `err.message`), client-only rate limits, & incomplete Admin Edit/Role forms | Security & Validation | Exposes Postgres details; dropdown re-fetch loops wipe input; `UserEdit` allows self-demotion | Replace raw `err.message` with `sanitizeErrorMessage`; decouple filter state from `useCallback` loaders; enforce current password check + self-edit block + Edge Function strict password parity + server CORS restriction; fix `ThemeProvider` initial FOUC. | Multi-file cleanup (`Hod*`, `Faculty*`, `ThemeProvider.tsx`, `index.html`, `UserEdit.tsx`) | None |
| **P2-7** | Student missing features (Timetable, Subject Attendance Breakdown, Course Files) & No-op report selectors | `student/*`, `HodStudentReportsPage`, `LabReportsPage` | Students cannot view timetable or real session attendance; coordinator/report mode controls do nothing | Add `/student/timetable` & real `theory_attendance_records` breakdown; remove or wire period/mode grouping in `HodStudentReportsPage` & `LabReportsPage`; clarify or remove stub `PARENT` role. | `src/pages/student/*`, `HodStudentReportsPage.tsx`, `LabReportsPage.tsx` | None |
| **P2-8** | Unscoped `reportGenerator`, UTC/local date drift, & orphan Storage files on delete | Helpers & Storage | Midnight date shift in non-UTC zones; orphaned storage costs | Unify `getLocalTodayIso()` everywhere; clean up storage paths in `e-institute-files` on record deletion; enforce MIME allowlist & 10MB limit inside Supabase bucket settings. | `Faculty*.tsx`, `Activity*.tsx`, `LabReportsPage.tsx` | None |

### P3 — Low (Polish, Maintainability & Testing Infrastructure)

| ID | Problem | Affected Module | Why It Matters | Recommended Solution | Target Files / DB Objects | Dependencies |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **P3-1** | Monolithic components (`HodDashboard` 2693 LOC) & duplicated helpers/headers/skeletons | Maintainability | High regression risk; `39` hand-rolled headers, duplicate pagination & role maps | Extract shared hooks (`usePaginatedQuery`), consolidate `ROLE_DASHBOARDS`, adopt `PageHeader`, `LoadingSkeleton`, `EmptyState`, and split `HodDashboard`. | `src/pages/hod/HodDashboard.tsx`, `src/lib/*`, `src/pages/*` | None |
| **P3-2** | Dead imports, unused Tailwind tokens/CSS vars, stale PWA `manifest.webmanifest`, missing ESLint/Vitest/Playwright | Tooling & CI | No automated regression checks; stale Indigo manifest metadata | Clean 6 unused imports & dead CSS rules; update `manifest.webmanifest` to Amethyst colors; add Vitest unit/RTL tests, Playwright RBAC/responsive tests, and ESLint in `package.json`. | `package.json`, `tsconfig.json`, `public/manifest.webmanifest`, `src/index.css` | None |

---

## 13. Final Assessment

### 13.1 Evidence-Based Category Ratings

| Evaluation Dimension | Rating | Evidence-Based Justification |
| :--- | :---: | :--- |
| **Frontend Quality** | **6.0 / 10** | Clean React + TypeScript strict compile (`0` TS errors), modular newer Admin ERP pages, good client input validators, but dragged down by `25+` non-paginated queries, dropdown re-fetch bugs, inconsistent `PageHeader`/error adoption (`64` raw error leaks), missing Student/Timetable connections, and unapplied `React.lazy` splitting. |
| **Backend Quality** | **4.5 / 10** | Edge Function (`admin-hod-manager`) and `020` RPCs establish sound Admin transactional patterns, but `FunctionsHttpError` handling hides server messages, client-only geofencing/rate-limiting lacks server enforcement, `students.attendance_percentage` has zero sync triggers, and `complete_schema.sql` is badly out of sync with `014`–`020`. |
| **Database Quality** | **4.0 / 10** | Well-structured relational core (`020` `branches`, `hod_branch_assignments`, partial unique active HOD index) undermined by `017` deadlocking `seating_allocations`, regression of `009`/`011`/`012`/`014` protections, un-cascaded/email-coupled IDs, missing Diploma/Degree composite unique keys, zero sync triggers, and missing expression/FK indexes. |
| **Security** | **3.0 / 10** | Critical P0 flaws (`is_admin()` trusting user-writable `user_metadata`, `019` cross-branch staff mutation, `016` open `storage.objects` & student `marks_obtained` self-update, `017` open `theory_attendance_records`, HTML export XSS) override otherwise thoughtful password strength checks and XSS escaping helpers (`security.ts`). **Do not deploy to production until P0s are patched.** |
| **UI/UX** | **6.5 / 10** | Cohesive Amethyst theme identity and structured multi-role workflows across Admin/HOD/Faculty portals, penalized by broken `bg-white/92` class, 15+ dark mode AA contrast gaps, FOUC dark-mode flash, notification popover left-clipping (`640–1023px`), squeezed `AdminReports` dates, and dark-mode/sortable-header print regressions. |
| **Performance** | **4.5 / 10** | Eagerly preloads `~2.02 MiB` JS (`573 KB` gzip) on `/login` with zero route code splitting, broken `lucide-react` chunk rule, unused `html2canvas`/`canvg`, unused Babel/Sucrase dependencies, and client-side full-table analytics aggregation. |
| **Test Coverage** | **1.0 / 10** | Zero unit tests, zero integration/RLS tests, zero Playwright E2E scripts, zero lint checks in `package.json`, and live browser/Supabase verification remains blocked here (`DevToolsActivePort` missing). Only `tsc --noEmit` and `vite build` exist. |
| **Overall Production Readiness** | **4.0 / 10 (NOT READY)** | Feature foundation is strong and repairable, **provided P0 security/RLS fixes, migration `020` + security patch `021`, attendance sync triggers, Diploma/Degree key fixes, and live E2E verification are completed first.** |

---

### 13.2 Direct Answers to Your 10 Core Audit Questions

1. **What is working correctly?**  
   Strict TypeScript compilation & Vite bundling pass (`0` errors); PKCE session lifecycle, inactivity timeout, password strength rules/meter, and core role routing (`ProtectedRoute`) are structurally sound; `BranchesPage`, `HodsList`, `AdminDashboard` (12 KPIs), `FacultyAttendancePage` theory saving, `HodDashboard` (with newly added pagination & dynamic error/threshold guards), and `adminHelpers` 1,000-row pagination patterns provide a strong functional base once backend migrations/patches are applied.
2. **What is not working?**  
   - **Seating Allocations (`HodAllocationsPage`)** is deadlocked by RLS (`017:34,205` enabled RLS with 0 policies).  
   - **`students.attendance_percentage` & `is_defaulter`** never update from recorded sessions (`StudentDashboard`, `FacultyDefaultersPage`, `HodStudentReportsPage` show stale `100%` / `false`).  
   - **Disabled HOD accounts & Branch/HOD CRUD** will not run live until migration `020` + Edge Function are executed.  
   - **Replacement Faculty Attendance (`FacultyAdjustmentPage`):** Substituted teachers cannot mark attendance because `FacultyAttendancePage` only reads `subject_allocations`.  
   - **Light-Mode Card Backgrounds (`bg-white/92`)** on Home & Login pages drop out silently in compiled Tailwind CSS.
3. **What is incomplete?**  
   Diploma vs. Degree separation outside Admin pages (HOD/Faculty/Student/Timetable omit `branch_id`/`academic_level`), `HodStudentReportsPage` Period selector & `LabReportsPage` Mode selector (no-op controls), `UsersList`/`UserEdit`/`FacultyPage` Auth-user sync, practical absent marking, `HodForm`/`HodsList` Edge Function error parsing, `CampusSettingsPage` `attendance_threshold` UI, and dark-mode contrast/print CSS coverage.
4. **What is missing?**  
   Server-side geofence & practical-window enforcement; student attendance sync triggers; Student personal Timetable & real Subject Attendance pages; Student read view for `course_files`; Coordinator turnout/feedback views (`event_attendance`/`event_feedback`); actual `PARENT` portal implementation (or cleanup); automated Vitest/Playwright test suite & ESLint config; DB expression/FK indexes.
5. **What is unnecessary?**  
   Runtime dependencies `@babel/core`, `@babel/preset-env`, `sucrase`; dead `preinstall` hook; broken `vendor-icons` `manualChunks` rule; empty `PARENT` role stubs across forms; unused `subjects`/`class_subjects` & `014` RPCs if unused; 18 unused Tailwind `brand.*` tokens, 14 unused CSS variables, 6 dead legacy `.text-[#...]` overrides, and duplicated utility helpers/headers.
6. **What should be improved?**  
   Consolidate `user_id`-based foreign keys (`profiles` -> `auth.users`, `hods`/`faculty`/`students` -> `profiles`); adopt React route lazy loading + dynamic `xlsx`/`jspdf` imports; unify pagination & sanitized error handling across all pages; standardize `PageHeader`/`LoadingSkeleton`/`EmptyState`; fix `useCallback` dropdown reload traps, UTC vs. local date consistency, and responsive grids (`AdminReports`, `HodNotificationPopover`, `ModalDialog`).
7. **What should be added?**  
   Migration `021` (security hotfixes + missing RLS/triggers/indexes/cascades); automated RBAC/RLS verification tests + UI Vitest/Playwright suite; audit-safe branch name sync or immutable branch references across academic tables; storage object cleanup on record delete.
8. **What needs configuration?**  
   Run `020_institute_admin_system.sql` + a security patch migration (`021`); deploy `supabase/functions/admin-hod-manager/index.ts` and restrict its CORS origin; harden Supabase Auth settings (rotate seeded `018` admin password, enforce Auth rate limits, disable open self-signup or lock `handle_new_user()` to `STUDENT`); set `e-institute-files` MIME/size restrictions in Supabase Dashboard; seed singleton `campus_settings` coordinates; update `public/manifest.webmanifest` colors & `vite.config.ts`.
9. **What security risks exist?**  
   `is_admin()` privilege escalation via `user_metadata`; public signup role escalation; cross-branch HOD takeover via `019 hod_manage_staff_profiles`; student read access to all `theory_attendance_records` (`017`) and all `e-institute-files` storage files (`016`); student self-grading (`practical_submissions` `UPDATE`); stored XSS in HTML exports/templates; client-side only geofencing & rate-limiting; CSV/Excel formula injection on 5 un-sanitized exports.
10. **What must be fixed before production deployment?**  
    All **7 P0 items** (`P0-1` through `P0-7`), **`P1-1`** (attendance % sync trigger), **`P1-2`** (server geofence & `campus_settings` lock), **`P1-4`** (`Login` error wipe & Edge error parsing), **`P1-5`** (HOD Lab Assistant dept isolation & Auth sync), and executing a full live authenticated browser + PostgreSQL RLS penetration/regression pass across Admin, HOD (Diploma & Degree), Faculty, and Student accounts.
