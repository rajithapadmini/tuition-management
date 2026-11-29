# Tuition Management App - Scenario Test Report

## Execution summary

| Item | Result |
|---|---|
| Execution date | 2026-11-29 |
| Runtime | Node.js 22.23.5 |
| Test command | `npm test` |
| Automated scenarios | 14 passed, 0 failed |
| Test style | HTTP integration tests plus fee-calculation checks |
| Data safety | Tests use a temporary SQLite database; the app's normal `data` folder is not used |

## Test data

The test setup loads the application's demo seed into an isolated temporary database. It includes:

- 12 class/division batches across classes 8, 9, and 10
- 147 demo students, student logins, and a teacher assigned to 9-A, 9-B, and 10-A
- Demo dues, payment history, attendance history, tests, and marks
- An additional test-only student (`QA-POS-001`) and teacher (`qa.teacher`)
- A test-only attendance mark, test named `Scenario test` (100 maximum marks), score of 85, and a 500-unit UPI fee payment

Test credentials are fixtures only: `admin / admin123`, `teacher1 / teacher123`, and the seeded student login with `student123`. They are not read from or written to the real application database.

## Module coverage and results

| Module | Positive scenario | Negative scenario | Result |
|---|---|---|
| Authentication | Login page loads; admin, teacher, and student can sign in | Incorrect admin password returns HTTP 401 | PASS |
| Dashboard | Admin opens dashboard successfully | Student cannot open the admin dashboard (HTTP 403) | PASS |
| Role and batch access | Teacher opens attendance for assigned class 9-A | Teacher cannot open attendance for unassigned class 8-A (HTTP 403) | PASS |
| Password management | Change-password page loads for signed-in admin | Password below minimum length is rejected (HTTP 400) | PASS |
| Student management | Admin creates a student and login account | Duplicate roll number is rejected (HTTP 400) | PASS |
| Attendance | Teacher saves an absent mark for today | Attendance submission for an unassigned batch is rejected (HTTP 403) | PASS |
| Tests and marks | Teacher creates a test and saves score 85/100 | Score 101/100 is skipped; existing valid score remains unchanged. Test creation for an unassigned batch is rejected (HTTP 400) | PASS |
| Fees and receipts | Valid UPI payment creates a receipt; fee calculations cover partial, advance, and voided payments | Zero-value collection is rejected (HTTP 400); voided payments no longer count as paid | PASS |
| Reports | Report page renders; CSV, XLSX, and PDF exports return non-empty files | Unsupported export format is rejected (HTTP 400) | PASS |
| Classes and settings | Admin saves center settings and receipt prefix | Invalid batch fee is ignored; existing fee remains unchanged | PASS |
| User management | Admin creates a teacher and assigns a batch | Duplicate username is rejected (HTTP 400) | PASS |
| Student portal and receipt privacy | Student opens their own progress page | Student cannot view another student's receipt (HTTP 404) | PASS |

## Scenario outcome

All 14 automated scenarios passed. The suite exercises both successful workflows and invalid or unauthorized inputs across the main application modules. No production/demo database or user data is modified by running the suite.

## Run it again

From the project directory, run:

```powershell
npm test
```

The test runner selects Node.js 22 and removes its temporary test database after the run.

## Scope notes

This is an automated functional regression suite, not a full manual acceptance, load, accessibility, browser-compatibility, or security penetration test. External integrations and deployment/Nginx behavior are not exercised.
