# IskoolarLink – User Guide

Two kinds of users work in IskoolarLink:

- **Administrator** (registrar staff): manages students, programs, classes, applications, documents and grades.
- **Student**: applies for enrollment, uploads requirements, and views schedule, grades and registration form.

Open **http://localhost:3000** in a browser (Chrome or Edge recommended).

---

## Part 1 · Everyone

### Signing in
Enter your email (students can also use their student number) and password, then press **Sign in**.
After too many failed attempts the sign-in is paused for a while; wait and try again.

### Accepting an invitation
New accounts are created by invitation only. Open the link in the invitation email, choose a password
that meets the rules shown on the page, and you are signed in.

### Forgot password
On the sign-in page press **Forgot password?**, enter your email, and open the link in the email that
arrives. The link works once and expires after a short time.

### Notifications
The bell at the top shows new notifications: application decisions, document reviews, section
assignments and, for administrators, new applications.

### Signing out
Press **Logout** in the menu. Always sign out on shared computers.

---

## Part 2 · Administrator

### Dashboard
Shows total students, students currently enrolled, pending and approved applications this semester,
the most recent enrollment applications, recent activities and the distribution of students per
department.

### Settings
- **Academic calendar:** choose the school year and semester, the enrollment window (open and close
  dates) and the default section capacity.
- **Notifications and security:** turn notification types on or off.
- **Institution details:** university, campus and registrar email shown across the system.
- **Update password:** change your own password. Your other signed-in sessions are signed out.

### Departments and Programs
Add departments and the programs under them. A program can be closed to new applicants without
deleting it.

### Class and Section Management
This page has four tabs:

1. **Subjects:** add subjects with code, title and units. A subject can be used by any program or
   section (general education subjects included).
2. **Rooms:** add classrooms and labs. Each room shows when it is already in use.
3. **Sections:** press **+ Create section** and pick the program, year level, name and capacity.
   - **Manage schedule:** add subjects (classes) to the section, then add meeting days, times and
     rooms. The system refuses a meeting that clashes with the section's other classes or with
     another class in the same room.
   - **Assign students:** lists approved students of that program and year level who don't have a
     section yet. Choose one and press **Confirm assignment**. Capacity is checked every time.
4. **Grades:** see below.

### Student Management
- **Student directory:** search and filter all students; open one to see the profile, enrollment
  history and activity.
- **Add new student:** enter the student's details. An invitation email is sent so the student can
  set a password.
- **Edit:** change a student's details. Academic fields lock once the student has records that depend
  on them.
- **Archive / Restore:** archived students cannot sign in; their records are kept. See them with
  **View archive**.

### Enrollment Management
Lists the applications of the current term. Filter by status or department, or search by name or
reference number. Open one to review it:

1. Check the personal, program and academic information.
2. Review every uploaded document (see *Document Verification*).
3. Choose a decision:
   - **Approve:** only possible when every required document is verified.
   - **For Compliance:** sends the application back with notes on what to correct. The student
     uploads new files and resubmits; the application then returns to the review queue. Until they
     resubmit, the page shows *"Waiting for the student to resubmit"* and decisions are locked.
   - **Reject:** requires a reason, which the student can read.

| Status        | Meaning                                              |
|---------------|------------------------------------------------------|
| Pending       | Submitted, not yet opened                            |
| Under Review  | An administrator started reviewing                   |
| For Compliance| Returned to the student for corrections              |
| Approved      | Accepted; the student can be assigned to a section   |
| Rejected      | Not accepted                                         |

### Document Verification
Lists uploaded files. It shows **Pending verification** first; use the **Status** filter for others.
Press **Preview →** to open a file, tick the checks (name matches, complete and readable, issued by an
authorized institution), and choose **Verify** or **Needs Resubmission** with a remark.
Files can only be decided while the application is Pending or Under Review.

### Grades
Open **Class and Section Management → Grades** and pick a class to open its grade sheet.

1. Enter each student's percentage. The system converts it to the CvSU grade
   (e.g. 96.65 → 1.25) and shows the remark. You can also mark **INC** (Incomplete) or **DRP** (Dropped).
2. **Save drafts** as often as you like. Students do not see drafts.
3. **Release grades** when every student has a grade. Students can then see them.
4. To change a released grade, use **Correct a released grade** and give a reason (at least
   10 characters). Every change is kept in **Grade history**.

| Grade        | Remark                                   |
|--------------|------------------------------------------|
| 1.00 – 3.00  | Passed                                   |
| 4.00 / INC   | Incomplete (not counted in the GWA)      |
| 5.00         | Failed (counted in the GWA)              |
| DRP          | Dropped (not counted in the GWA)         |

### Reports
Pick a school year and semester at the top. Every report counts **enrollees**: students whose
application was approved for that term, with or without a section. Each report has a
**↓ Download PDF** button. Every download is recorded in the activity log.

- **Enrollees per department:** departments ranked by number of enrollees, highest first, with how
  many already have a section, how many are still waiting for one, the total and each department's
  share.
- **Enrollees per program:** every program grouped under its department, with counts per year level.
- **Class list:** choose a section to see its students sorted by last name. The PDF has an empty
  signature column for printing and attendance sheets.

### User Management
Lists every account, both administrators and students, with its status (Invited, Active or
Deactivated). Filter by role or status, or search by name or email.

- **+ Invite user:** invite another administrator by email.
- **Resend invitation:** sends a new link to someone who hasn't set a password yet; the old link
  stops working. **Revoke invitation** cancels the link.
- **Deactivate account / Reactivate:** a deactivated account cannot sign in. A reason is required.
  You cannot deactivate your own account.

---

## Part 3 · Student

### Dashboard
Shows your application status, what to do next, and recent notifications.

### Enrollment
Fill in the application in five steps. **Continue** saves each step, so you can leave and come back.

1. Personal information
2. Department and program
3. Academic details (new student, transferee and so on)
4. Upload requirements (PDF, JPG or PNG, up to the size shown)
5. Review, tick the confirmation box, and **Submit**

You receive a **reference number**. Applications are accepted only while the enrollment window is open.

### My Documents
One card per requirement, showing the file, its status and the registrar's remarks.

- **Pending Verification:** waiting for the registrar.
- **Verified:** accepted; it can't be replaced.
- **Needs Resubmission:** read the remark and upload a new file with **Replace file**.

**If the registrar returns your application (For Compliance):** a box at the top shows the registrar's
notes. Upload the corrected files, then press **Resubmit now**. Your application is **not** sent back
to the registrar until you resubmit.

### My Profile
Shows your personal and academic details. You can update your contact information and upload a
profile photo (JPG or PNG). Other details are changed by the registrar.

### Academic Information
After you are approved and assigned to a section: your program, section, subjects, units and weekly
schedule with rooms.

### Grades
Your released grades per term, with units earned and your GWA (General Weighted Average).
Grades appear only after the registrar releases them.

### Registration Form
Available once you are approved and assigned to a section. Press the download button to get your
official registration form as a PDF.

### Settings
- **Password and security:** change your password.
- **Notifications:** choose whether to receive emails about status updates and document reviews.
