import type { ImageGenerationJob, ImageGenerationJobStore } from "../core/types.js";

export const createInMemoryImageGenerationJobStore = (): ImageGenerationJobStore => {
  const jobs = new Map<string, ImageGenerationJob>();

  return {
    async create(job) {
      jobs.set(job.id, { ...job });
    },
    async getById(jobId) {
      const job = jobs.get(jobId);
      return job ? { ...job, artifacts: [...job.artifacts] } : null;
    },
    async update(job) {
      jobs.set(job.id, { ...job, artifacts: [...job.artifacts] });
    },
  };
};
