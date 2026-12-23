// Background work the user should see (sync, backup, update, transcription): the sidebar lists these while they run.
import { bus } from './bus.js';

const jobs = new Map();
export const listJobs = () => [...jobs.values()];
const emit = () => bus.emit('jobs', listJobs());

// runs fn as a visible job; fn gets set(detail) for progress text like "40%"
export async function job(id, label, fn) {
  jobs.set(id, { id, label, detail: '' });
  emit();
  try { return await fn((detail) => { jobs.set(id, { id, label, detail }); emit(); }); }
  finally { jobs.delete(id); emit(); }
}
