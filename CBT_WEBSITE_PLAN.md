# PRESIDO-CBT Website Plan

## Goals
- Deliver secure, scalable computer-based testing for university courses
- Support objective (auto-graded) and subjective (manually graded) questions
- Reduce administrative overhead of paper-based exams
- Branding: PRESIDO-CBT with sleek green interface
- Ensure academic integrity during remote/in-person exams

## User Roles & Permissions

| Role | Capabilities |
|------|-------------|
| Student | Register/enroll, view exam schedule, take exams, view own results/grades |
| Instructor/Lecturer | Create courses, build question banks, author exams, grade essays, view class results |
| Exam Officer/Proctor | Verify student identity, monitor live exams, flag violations |
| Administrator | Manage users, departments, colleges, courses, semesters, system config, audit logs |

## Functional Modules

### A. Identity & Access Management
- RBAC with role-based route guards
- Login/registration, password reset, MFA (optional)
- Session management with timeout (critical during active exams)

### B. Academic Structure
- Departments, Colleges, Programs
- Courses (course code, title, credit units, semester)
- Course offerings (lecturer assignment per semester)
- Student enrollment/course registration

### C. Question Bank
- Question types: Multiple Choice, True/False, Fill-in-the-blank, Essay, Matching
- Difficulty levels, tags/topics, Bloom's taxonomy
- Bulk import (CSV/Excel), versioning, soft delete

### D. Exam Authoring
- Create exams from question bank or random pools
- Time limits, attempt limits, start/end window
- Question shuffling, option shuffling, per-question weighting
- Publish/draft/archive states

### E. Exam Delivery (Secure)
- Lockdown mode (disable copy/paste, right-click, tab switching warnings)
- Webcam/screen monitoring (optional proctoring)
- Auto-save answers, connection loss handling
- Submit & lock on time expiry

### F. Grading & Results
- Auto-grading for objective questions
- Manual grading interface for essays/subjective
- Grade release control (instructor releases results)
- Transcript/CGPA computation per student

### G. Scheduling & Proctoring
- Exam timetable with rooms/halls allocation
- Proctor assignment, live monitoring dashboard
- Violation flagging & incident reports

### H. Reporting & Analytics
- Per-exam performance analytics, item analysis (difficulty/discrimination)
- Department/college dashboards
- Audit logs (who accessed what, when)

## Non-Functional Requirements
- **Security:** OWASP Top 10 compliance, HTTPS, encrypted passwords, exam content encrypted at rest
- **Availability:** No interruptions during exams; support high concurrency during peak windows
- **Integrity:** Tamper-proof answer submissions, timestamps, audit trails
- **Accessibility:** WCAG 2.1 AA compliance
- **Scalability:** Support 1,000+ concurrent exam takers

## Recommended Technical Stack
- **Backend:** Spring Boot 3.x, Java 17+, Spring Security, Spring Data JPA
- **Database:** PostgreSQL (recommended) or MySQL
- **Frontend:** React + TypeScript (or Thymeleaf)
- **Build:** Maven or Gradle
- **Cache/Session:** Redis
- **Document storage:** S3/minIO
- **Testing:** JUnit 5, Mockito, Testcontainers, Cypress/Playwright
- **CI/CD:** GitHub Actions / GitLab CI

## Key Data Entities
`User`, `Role`, `Department`, `College`, `Course`, `CourseOffering`, `Enrollment`, `Question`, `QuestionOption`, `Exam`, `ExamQuestion`, `ExamSession`, `Answer`, `Submission`, `Grade`, `ProctorLog`, `AuditLog`

## High-Level API Surface
- `POST /api/auth/login`, `/api/auth/register`, `/api/auth/logout`
- `GET/POST /api/courses`, `/api/courses/{id}/enroll`
- `GET/POST /api/colleges`, `/api/colleges/{id}/departments`
- `GET/POST /api/departments`, `/api/departments/{id}/courses`
- `GET/POST /api/questions`, `/api/questions/bulk-import`
- `GET/POST /api/exams`, `/api/exams/{id}/start`, `/api/exams/{id}/submit`
- `GET/POST /api/exams/{id}/answers`, `/api/exams/{id}/grade`
- `GET /api/results`, `/api/analytics`
- `GET /api/audit-logs` (admin only)

## Security & Anti-Cheating Controls
- CSRF protection, same-site cookies, rate limiting on login
- Exam sessions bound to IP/User-Agent with anomaly detection
- Tab-switch and copy-paste detection + server-side event logging
- Proctor review queue for flagged sessions
- Time-bound access tokens for exam taking

## Development Phases

| Phase | Focus | Deliverable |
|-------|-------|-------------|
| Phase 1 | Core auth, users, courses, departments, colleges | MVP: auth + academic structure |
| Phase 2 | Question bank + exam authoring | Instructors can build & publish exams |
| Phase 3 | Secure exam taking + auto-grading | Students can take & submit exams |
| Phase 4 | Manual grading, results release, transcripts | Full grading workflow |
| Phase 5 | Proctoring dashboard, scheduling, analytics | Full university deployment |
| Phase 6 | Hardening, accessibility audit, performance testing | Production readiness |

## Testing Strategy
- Unit tests (service/controller layer), integration tests with Testcontainers
- E2E flows: exam creation → taking → grading → result release
- Load testing for concurrent exam scenarios
- Penetration test before production launch

## Risks & Mitigations
- **Exam interruption:** Auto-save answers, resume session, grace period
- **Cheating:** Lockdown browser, proctoring, IP/device fingerprinting, question randomization
- **Data loss:** Regular DB backups, transactional submissions
- **Scalability during peak:** Redis caching, read replicas, auto-scaling