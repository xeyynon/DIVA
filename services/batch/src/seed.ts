// Sample courses, each with rule version 1. Safe to run again: existing courses are left alone.
import { createDb, getRedis, log } from '@diva/platform';
import { addCourse } from './batches';
import { migrateBatch } from './db/migrate';

const SAMPLE_COURSES = [
  { courseId: 'ELEC-101', name: 'Electrician Basics (sample course)', rules: { minAttendancePct: 75, minMarks: 40 } },
  { courseId: 'RETAIL-101', name: 'Retail Sales (sample course)', rules: { minAttendancePct: 70, minMarks: 50 } },
];

const connection = createDb('batch');
await migrateBatch(connection);
for (const course of SAMPLE_COURSES) {
  const added = await addCourse(connection.db, course, 'seed');
  log('batch').info(added ? 'course added' : 'course already there', { courseId: course.courseId });
}
await connection.pool.end();
// The events written above are published by the running service's relay.
getRedis().disconnect();
