/** Clean, strictly anti-leakage course definitions for benchmarking. */

import type { CourseSourceSpec } from './prep.ts'

const EVAL_COURSES = '/Users/stef/Projects/study-tools/lectern/eval-results/v3-courses'

const ENT_SLIDES = `${EVAL_COURSES}/108v2-run1/slides`
const ENT_EXAMS_DIR = `${EVAL_COURSES}/108v2-run1/exams`

/** Strictly the 14 pre-2022 Entrepreneurship papers (2022-2026 papers held out for dev/test!). */
const ENT_PRE2022_EXAMS = [
  '01_Exam Winter12-13.pdf',
  '02_Exam Summer13.pdf',
  '03_Exam Winter13-14.pdf',
  '04_Exam Summer14.pdf',
  '05_Exam Winter14-15.pdf',
  '06_Exam Summer15.pdf',
  '07_Exam Winter15-16.pdf',
  '08_Exam Summer 16.pdf',
  '09_Exam Winter16-17.pdf',
  '10_Exam Summer17.pdf',
  '11_Exam Winter17-18.pdf',
  '12_Exam Winter18-19.pdf',
  '13_Exam Summer19.pdf',
  '14_Exam Winter19-20.pdf',
]

const ENT_ALL_LECTURES = [
  { number: 1, file: '01_eEship(w) - Intro.pdf', titleHint: 'Entrepreneurship and Its Context' },
  { number: 2, file: '02_eEship(w) - Session1.pdf', titleHint: 'Who are these entrepreneurs?' },
  { number: 3, file: '03_eEship(w) - Session2.pdf', titleHint: 'How do entrepreneurs think?' },
  { number: 4, file: '04_eEship(w) - Session3.pdf', titleHint: 'Generating entrepreneurial ideas' },
  { number: 5, file: '05_eEship(w) - Session4.pdf', titleHint: 'From Idea to Opportunity' },
  { number: 6, file: '06_eEship(w) - Session5.pdf', titleHint: 'Lean start-up and market entry' },
  { number: 7, file: '07_eEship(w) - DB1.pdf', titleHint: 'Impact entrepreneurship' },
  { number: 8, file: '08_eEship - Session6.pdf', titleHint: 'Financing and venture growth' },
  { number: 9, file: '09_eEship(w) - Session7.pdf', titleHint: 'Organizing a Growing Venture' },
  { number: 10, file: '10_eEship(w) - DB2.pdf', titleHint: 'Digital entrepreneurship' },
  { number: 11, file: '11_eEship(w) - Session8.pdf', titleHint: 'Ending the venture' },
]

const GDB_SLIDES = `${EVAL_COURSES}/gdb-342-v2/slides`
const GDB_EXAMS_DIR = `${EVAL_COURSES}/gdb-342-v2/exams`

/** Strictly the 4 oldest GDB exams (WS21:22 Retake & WS22:23 Endterm held out for B2!). */
const GDB_TRAIN_EXAMS = [
  'WS09:10 Endterm.pdf',
  'WS16:17 Endterm.pdf',
  'WS19:20 Endterm.pdf',
  'WS20:21 Endterm.pdf',
]

export const GDB_HELD_OUT_EXAMS = [
  `${GDB_EXAMS_DIR}/WS21:22 Retake.pdf`,
  `${GDB_EXAMS_DIR}/WS22:23 Endterm.pdf`,
]

const GDB_CORE_LECTURES = [
  { number: 2, file: 'Kapitel2TUM.pdf', titleHint: 'Datenbankmodellierung (ER)' },
  { number: 3, file: 'Kapitel3TUM.pdf', titleHint: 'Relationales Modell und Anfragen' },
  { number: 4, file: 'Kapitel4TUM.pdf', titleHint: 'SQL: Anfragen und Erweiterungen' },
  { number: 6, file: 'Kapitel6TUM.pdf', titleHint: 'Relationale Entwurfstheorie' },
  { number: 9, file: 'Kapitel9TransactionsTUM.pdf', titleHint: 'Transaktionsverwaltung' },
  { number: 10, file: 'Kapitel10RecoveryTUM.pdf', titleHint: 'Fehlerbehandlung und Recovery' },
  { number: 11, file: 'Kapitel11ConcurrencyControlTUM.pdf', titleHint: 'Mehrbenutzersynchronisation' },
]

export const DATASETS: Record<'ent' | 'ent-mini' | 'gdb-core', CourseSourceSpec> = {
  ent: {
    id: 'ent',
    language: 'en',
    slidesDir: ENT_SLIDES,
    slideFiles: ENT_ALL_LECTURES,
    examsDir: ENT_EXAMS_DIR,
    examFiles: ENT_PRE2022_EXAMS,
  },
  'ent-mini': {
    id: 'ent-mini',
    language: 'en',
    slidesDir: ENT_SLIDES,
    slideFiles: [ENT_ALL_LECTURES[0]!, ENT_ALL_LECTURES[4]!, ENT_ALL_LECTURES[7]!],
    examsDir: ENT_EXAMS_DIR,
    examFiles: ENT_PRE2022_EXAMS,
  },
  'gdb-core': {
    id: 'gdb-core',
    language: 'de',
    slidesDir: GDB_SLIDES,
    slideFiles: GDB_CORE_LECTURES,
    examsDir: GDB_EXAMS_DIR,
    examFiles: GDB_TRAIN_EXAMS,
  },
}

export type DatasetId = keyof typeof DATASETS
