# IskoolarLink – Student Information and Enrollment System

A web-based student information and enrollment system for **Cavite State University – Silang Campus**.
Students apply for enrollment online, upload their requirements, and view their schedule, grades and
registration form. The registrar (Administrator) reviews applications and documents, manages programs,
subjects, rooms and sections, and encodes and releases grades.

| Part      | Technology                                                    |
|-----------|---------------------------------------------------------------|
| Frontend  | HTML, CSS, vanilla JavaScript (ES modules)                    |
| Backend   | Node.js + Express 5                                           |
| Database  | MariaDB (XAMPP), accessed with `mysql2` and parameterized SQL |
| Sessions  | `express-session` stored in the database                      |
| Security  | bcrypt, CSRF tokens, helmet, rate limiting, input validation  |
| Documents | `pdf-lib` for the printable registration form                 |

There are exactly two roles: **Administrator** and **Student**.

---

## 1. Requirements

- Windows 10 or 11
- [XAMPP](https://www.apachefriends.org/) (only **MySQL/MariaDB** is used, plus phpMyAdmin)
- [Node.js](https://nodejs.org/) LTS (version 20 or newer)
- A code editor such as VS Code

## 2. Folder layout

```
iskoolarlink/
├── backend/            Express server
│   ├── config/         .env loading, database pool, sessions
│   ├── routes/         URL → controller
│   ├── controllers/    reads the request, calls a service, sends JSON
│   ├── services/       business rules and SQL
│   ├── middleware/     sign-in, roles, CSRF, errors
│   ├── utils/          shared helpers (audit log, files, passwords…)
│   ├── scripts/        create-admin and the test scripts
│   ├── app.js          builds the Express app
│   └── server.js       starts the server
├── frontend/           pages, styles, scripts and images (served by Express)
├── database/           schema.sql, seed.sql, create-app-user.sql, verify.sql
├── storage/uploads/    uploaded files (never served directly)
├── .env.example        template for your settings
└── package.json
```

## 3. Setup

Run every PowerShell command from the project folder, e.g. `C:\Projects\iskoolarlink`.

### 3.1 Install the packages

```powershell
npm install
```

### 3.2 Create the database

1. Open the **XAMPP Control Panel** and press **Start** next to **MySQL**.
2. Open **http://localhost/phpmyadmin** (press Start next to Apache too if the page doesn't load).
3. Click the **Import** tab and import these files in order:
   1. `database/schema.sql`: creates the `iskoolarlink` database and its tables.
      Re-running it **deletes all data**.
   2. `database/seed.sql`: departments, programs, terms, document requirements, settings and the
      CvSU grade table. It contains no user accounts.
4. Open `database/create-app-user.sql` in VS Code. Replace both `ChangeThisPassword!` with a password
   of your own, then run the file in phpMyAdmin (Import, or paste it into the **SQL** tab).
   This creates `iskoolar_app`, a database account that can only read and write IskoolarLink data,
   so the app never uses `root`.
5. Optional check: run `database/verify.sql` in the **SQL** tab. Every row should say **OK**.

### 3.3 Create the `.env` file

```powershell
Copy-Item .env.example .env
```

Open `.env` and fill it in:

| Setting          | What to put                                                             |
|------------------|-------------------------------------------------------------------------|
| `DB_PASSWORD`    | the password you chose in `create-app-user.sql`                         |
| `SESSION_SECRET` | a long random text (at least 32 characters), see below                  |
| `MAIL_MODE`      | `console` prints emails in the terminal; `smtp` really sends them       |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | only needed when `MAIL_MODE=smtp`     |
| `MAIL_FROM`      | sender shown on emails, e.g. `IskoolarLink <no-reply@example.edu>`      |
| `APP_BASE_URL`   | address used in email links; default `http://localhost:3000`            |

To make a session secret:

```powershell
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

> **Never share or commit `.env`.** It holds your database password and session secret.

Check that the app can reach the database:

```powershell
npm run db:test
```

### 3.4 Create the first administrator

```powershell
npm run create-admin
```

Type the full name, position title, email and password when asked. The password is hidden while you
type and only its bcrypt hash is saved. Other administrators and all students are added from inside the
app by invitation.

### 3.5 Start the server

```powershell
npm run dev
```

Open **http://localhost:3000** and sign in. `npm run dev` restarts the server when a file changes;
use `npm start` for a normal run. Press **Ctrl + C** to stop.

## 4. How accounts are created

- **Administrator:** the first one is made with `npm run create-admin`. After that, an administrator
  invites others from **User Management**.
- **Student:** an administrator adds the student in **Student Management**. The student gets an
  invitation email (shown in the terminal when `MAIL_MODE=console`), opens the link and sets a password.

## 5. Tests

The server should be running (`npm run dev`) in another terminal. Some tests ask for an account's email
and password; the password is typed hidden.

```powershell
npm run db:test
npm run test:auth
npm run test:invite
npm run test:users
node backend/scripts/test-students.js
node backend/scripts/test-settings.js
node backend/scripts/test-grades.js
node backend/scripts/test-security.js
```

Sign-in is limited to 20 attempts per 15 minutes per device. If a test says *"Too many sign-in
attempts"*, restart the server and run it again.

## 6. Troubleshooting

| Problem                                   | Fix                                                                      |
|-------------------------------------------|--------------------------------------------------------------------------|
| `[database] Could not connect`            | Start MySQL in XAMPP; check `DB_USER` / `DB_PASSWORD` / `DB_NAME` in `.env` |
| `SESSION_SECRET … too short`              | Make a new secret with the command in 3.3                                |
| `MAIL_MODE is smtp but SMTP_HOST … empty` | Fill in the SMTP settings, or use `MAIL_MODE=console`                    |
| Port 3000 already in use                  | Close the other terminal running the server, or change `PORT` in `.env`  |
| Page looks old after a change             | Reload with **Ctrl + F5**                                                |

## 7. More documents

- `docs/USER_GUIDE.md`: how to use the system, for administrators and students
- `docs/NOTES_FOR_PROFESSOR.md`: design decisions, security and testing