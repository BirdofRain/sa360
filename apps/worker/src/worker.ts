import dotenv from "dotenv";
import { Worker } from "bullmq";
import {
  BULK_IMPORT_DELIVERY_QUEUE,
  COMPANY_SHEETS_DISPATCH_QUEUE,
  GHL_ASSOCIATION_DISPATCH_QUEUE,
  EXTERNAL_WEBHOOK_DELIVERY_QUEUE,
  EXTERNAL_WEBHOOK_NOTICE_QUEUE,
  GHL_LEAD_NOTICE_QUEUE,
  DELIVERY_HEALTH_MONITOR_QUEUE,
  OPS_HEALTH_SNAPSHOT_QUEUE,
  CONSUMER_AGE_BIRTHDAY_SWEEP_QUEUE,
  FACETS_SUPPLY_REBUILD_QUEUE,
  FULFILLMENT_SHADOW_QUEUE,
  META_DISPATCH_QUEUE,
  META_LEADGEN_FETCH_QUEUE,
} from "@sa360/shared";
import { redis } from "./lib/redis.js";
import { flushLogger, logger } from "./lib/logger.js";
import { startRuntimeDiagnostics } from "./lib/runtime-diagnostics.js";
import { logM1AEvent } from "./lib/m1a-event-log.js";
import { processMetaDispatch } from "./processors/meta-dispatch.processor.js";
import { processBulkImportDelivery } from "./processors/bulk-import-delivery.processor.js";
import { processFulfillmentShadowJob } from "./processors/fulfillment-shadow.processor.js";
import { processFacetsSupplyRebuildJob } from "./processors/facets-supply-rebuild.processor.js";
import { processMetaLeadgenFetchJob } from "./processors/meta-leadgen-fetch.processor.js";
import { processConsumerAgeBirthdaySweepJob } from "./processors/consumer-age-birthday-sweep.processor.js";
import { processCompanySheetsDispatchJob } from "./processors/company-sheets-dispatch.processor.js";
import { processGhlAssociationDispatchJob } from "./processors/ghl-association-dispatch.processor.js";
import { processExternalWebhookDeliveryJob } from "./processors/external-webhook-delivery.processor.js";
import { processExternalWebhookNoticeJob } from "./processors/external-webhook-notice.processor.js";
import { processGhlLeadNoticeJob } from "./processors/ghl-lead-notice.processor.js";
import { processDeliveryHealthMonitorJob } from "./processors/delivery-health-monitor.processor.js";
import { processOpsHealthSnapshotJob } from "./processors/ops-health-snapshot.processor.js";
import { logBulkImportWorkerStartupDiagnostics } from "./lib/bulk-import-worker-diagnostics.js";
import { syncFacetsSupplyRebuildScheduleOnWorkerStart } from "./lib/facets-supply-rebuild-schedule.js";
import { syncConsumerAgeBirthdaySweepScheduleOnWorkerStart } from "./lib/consumer-age-birthday-sweep-schedule.js";
import { syncCompanySheetsDispatchScheduleOnWorkerStart } from "./lib/company-sheets-dispatch-schedule.js";
import { syncGhlAssociationDispatchScheduleOnWorkerStart } from "./lib/ghl-association-dispatch-schedule.js";
import { syncExternalWebhookDeliveryScheduleOnWorkerStart } from "./lib/external-webhook-delivery-schedule.js";
import { syncExternalWebhookNoticeScheduleOnWorkerStart } from "./lib/external-webhook-notice-schedule.js";
import { syncGhlLeadNoticeScheduleOnWorkerStart } from "./lib/ghl-lead-notice-schedule.js";
import { syncDeliveryHealthMonitorScheduleOnWorkerStart } from "./lib/delivery-health-monitor-schedule.js";
import { syncOpsHealthSnapshotScheduleOnWorkerStart } from "./lib/ops-health-snapshot-schedule.js";
import { getOpsRecorder, noopOpsRecorder, type OpsRecorder } from "./lib/ops-instrumentation.js";

dotenv.config();

const stopRuntimeDiagnostics = startRuntimeDiagnostics((sample) => {
  logger.info("runtime.sample", sample);
});

const metaConcurrency = Number(process.env.META_DISPATCH_CONCURRENCY || 5);
const bulkImportConcurrency = Number(process.env.BULK_IMPORT_DELIVERY_CONCURRENCY || 2);
const fulfillmentShadowConcurrency = Number(process.env.FULFILLMENT_SHADOW_CONCURRENCY || 2);
const facetsSupplyRebuildConcurrency = Number(process.env.FACETS_SUPPLY_REBUILD_CONCURRENCY || 1);
const metaLeadgenFetchConcurrency = Number(process.env.META_LEADGEN_FETCH_CONCURRENCY || 2);
const consumerAgeBirthdaySweepConcurrency = 1;
const companySheetsDispatchConcurrency = 1;

const metaWorker = new Worker(
  META_DISPATCH_QUEUE,
  (job) => processMetaDispatch(job),
  {
    connection: redis,
    concurrency: metaConcurrency,
  }
);

const bulkImportWorker = new Worker(
  BULK_IMPORT_DELIVERY_QUEUE,
  processBulkImportDelivery,
  {
    connection: redis,
    concurrency: bulkImportConcurrency,
  }
);

const fulfillmentShadowWorker = new Worker(
  FULFILLMENT_SHADOW_QUEUE,
  (job) => processFulfillmentShadowJob(job),
  {
    connection: redis,
    concurrency: fulfillmentShadowConcurrency,
  }
);

const facetsSupplyRebuildWorker = new Worker(
  FACETS_SUPPLY_REBUILD_QUEUE,
  (job) => processFacetsSupplyRebuildJob(job),
  {
    connection: redis,
    concurrency: facetsSupplyRebuildConcurrency,
  }
);

const metaLeadgenFetchWorker = new Worker(
  META_LEADGEN_FETCH_QUEUE,
  (job) => processMetaLeadgenFetchJob(job),
  {
    connection: redis,
    concurrency: metaLeadgenFetchConcurrency,
  }
);

const consumerAgeBirthdaySweepWorker = new Worker(
  CONSUMER_AGE_BIRTHDAY_SWEEP_QUEUE,
  (job) => processConsumerAgeBirthdaySweepJob(job),
  {
    connection: redis,
    concurrency: consumerAgeBirthdaySweepConcurrency,
  }
);

const companySheetsDispatchWorker = new Worker(
  COMPANY_SHEETS_DISPATCH_QUEUE,
  (job) => processCompanySheetsDispatchJob(job),
  {
    connection: redis,
    concurrency: companySheetsDispatchConcurrency,
  }
);

const ghlAssociationDispatchWorker = new Worker(
  GHL_ASSOCIATION_DISPATCH_QUEUE,
  (job) => processGhlAssociationDispatchJob(job),
  {
    connection: redis,
    concurrency: 1,
  }
);

const externalWebhookDeliveryWorker = new Worker(
  EXTERNAL_WEBHOOK_DELIVERY_QUEUE,
  (job) => processExternalWebhookDeliveryJob(job),
  {
    connection: redis,
    concurrency: 2,
  }
);

const externalWebhookNoticeWorker = new Worker(
  EXTERNAL_WEBHOOK_NOTICE_QUEUE,
  (job) => processExternalWebhookNoticeJob(job),
  {
    connection: redis,
    concurrency: 1,
  }
);

const ghlLeadNoticeWorker = new Worker(
  GHL_LEAD_NOTICE_QUEUE,
  (job) => processGhlLeadNoticeJob(job),
  {
    connection: redis,
    concurrency: 1,
  }
);

const deliveryHealthMonitorWorker = new Worker(
  DELIVERY_HEALTH_MONITOR_QUEUE,
  (job) => processDeliveryHealthMonitorJob(job),
  {
    connection: redis,
    concurrency: 1,
  }
);

const opsHealthSnapshotWorker = new Worker(
  OPS_HEALTH_SNAPSHOT_QUEUE,
  (job) => processOpsHealthSnapshotJob(job),
  {
    connection: redis,
    concurrency: 1,
  }
);

const worker = metaWorker;

worker.on("completed", (job) => {
  logger.info("Job completed", { jobId: job.id, queue: job.queueName });
});

bulkImportWorker.on("completed", (job) => {
  logger.info("Bulk import job completed", { jobId: job.id });
});

fulfillmentShadowWorker.on("completed", (job) => {
  logger.info("Fulfillment shadow job completed", { jobId: job.id });
});

fulfillmentShadowWorker.on("failed", (job, err) => {
  logger.error("Fulfillment shadow job failed", {
    jobId: job?.id,
    error: err.message,
  });
});

facetsSupplyRebuildWorker.on("completed", (job) => {
  logger.info("Facets supply rebuild job completed", { jobId: job.id });
});

facetsSupplyRebuildWorker.on("failed", (job, err) => {
  logger.error("Facets supply rebuild job failed", {
    jobId: job?.id,
    error: err.message,
  });
});

metaLeadgenFetchWorker.on("completed", (job) => {
  logger.info("Meta leadgen fetch job completed", { jobId: job.id });
});

metaLeadgenFetchWorker.on("failed", (job, err) => {
  logger.error("Meta leadgen fetch job failed", {
    jobId: job?.id,
    error: err.message,
  });
});

consumerAgeBirthdaySweepWorker.on("completed", (job) => {
  logger.info("Consumer age birthday sweep job completed", { jobId: job.id });
});

consumerAgeBirthdaySweepWorker.on("failed", (job, err) => {
  logger.error("Consumer age birthday sweep job failed", {
    jobId: job?.id,
    error: err.message,
  });
});

companySheetsDispatchWorker.on("completed", (job) => {
  logger.info("Company sheets dispatch job completed", { jobId: job.id });
});

companySheetsDispatchWorker.on("failed", (job, err) => {
  logger.error("Company sheets dispatch job failed", {
    jobId: job?.id,
    error: err.message,
  });
});

externalWebhookDeliveryWorker.on("completed", (job) => {
  logger.info("External webhook delivery job completed", { jobId: job.id });
});

externalWebhookDeliveryWorker.on("failed", (job, err) => {
  logger.error("External webhook delivery job failed", {
    jobId: job?.id,
    error: err.message,
  });
});

externalWebhookNoticeWorker.on("completed", (job) => {
  logger.info("External webhook notice job completed", { jobId: job.id });
});

externalWebhookNoticeWorker.on("failed", (job, err) => {
  logger.error("External webhook notice job failed", {
    jobId: job?.id,
    error: err.message,
  });
});

deliveryHealthMonitorWorker.on("completed", (job) => {
  logger.info("Delivery health monitor job completed", { jobId: job.id });
});

deliveryHealthMonitorWorker.on("failed", (job, err) => {
  logger.error("Delivery health monitor job failed", {
    jobId: job?.id,
    error: err.message,
  });
});

opsHealthSnapshotWorker.on("failed", (job, err) => {
  logger.error("Ops health snapshot job failed", {
    jobId: job?.id,
    error: err.message,
  });
});

worker.on("failed", (job, err) => {
  const job_id = String(job?.id ?? "unknown");
  const request_id = `worker:${job_id}`;
  const eventUuid =
    job?.data && typeof job.data === "object" && "eventUuid" in job.data
      ? String((job.data as { eventUuid?: string }).eventUuid ?? "")
      : undefined;

  logM1AEvent("worker.job.failed", null, {
    job_id,
    request_id,
    status: "failed",
    event_uuid: eventUuid,
    error_message: err.message,
    log_level: "error",
  });

  logger.error("Job failed", {
    jobId: job?.id,
    error: err.message,
  });
});

bulkImportWorker.on("failed", (job, err) => {
  logger.error("Bulk import job failed", {
    jobId: job?.id,
    error: err.message,
  });
});

logger.info(
  `Worker started meta ${metaConcurrency}, bulk import ${bulkImportConcurrency}, fulfillment shadow ${fulfillmentShadowConcurrency}, facets supply rebuild ${facetsSupplyRebuildConcurrency}, meta leadgen fetch ${metaLeadgenFetchConcurrency}`
);
logBulkImportWorkerStartupDiagnostics();
void syncFacetsSupplyRebuildScheduleOnWorkerStart().catch((err) => {
  logger.error("Facets supply rebuild schedule sync failed", {
    error: err instanceof Error ? err.message : String(err),
  });
});
void syncConsumerAgeBirthdaySweepScheduleOnWorkerStart().catch((err) => {
  logger.error("Consumer age birthday sweep schedule sync failed", {
    error: err instanceof Error ? err.message : String(err),
  });
});
void syncCompanySheetsDispatchScheduleOnWorkerStart().catch((err) => {
  logger.error("Company sheets dispatch schedule sync failed", {
    error: err instanceof Error ? err.message : String(err),
  });
});
void syncGhlAssociationDispatchScheduleOnWorkerStart().catch((err) => {
  logger.error("GHL association dispatch schedule sync failed", {
    error: err instanceof Error ? err.message : String(err),
  });
});
void syncExternalWebhookDeliveryScheduleOnWorkerStart().catch((err) => {
  logger.error("External webhook delivery schedule sync failed", {
    error: err instanceof Error ? err.message : String(err),
  });
});
void syncExternalWebhookNoticeScheduleOnWorkerStart().catch((err) => {
  logger.error("External webhook notice schedule sync failed", {
    error: err instanceof Error ? err.message : String(err),
  });
});
void syncGhlLeadNoticeScheduleOnWorkerStart().catch((err) => {
  logger.error("GHL lead notice schedule sync failed", {
    error: err instanceof Error ? err.message : String(err),
  });
});
void syncDeliveryHealthMonitorScheduleOnWorkerStart().catch((err) => {
  logger.error("Delivery health monitor schedule sync failed", {
    error: err instanceof Error ? err.message : String(err),
  });
});

void syncOpsHealthSnapshotScheduleOnWorkerStart().catch((err) => {
  logger.error("Ops health snapshot schedule sync failed", {
    error: err instanceof Error ? err.message : String(err),
  });
});

let opsRecorder: OpsRecorder = noopOpsRecorder();
void getOpsRecorder()
  .then((recorder) => {
    opsRecorder = recorder;
    if (!recorder.enabled) return;
    companySheetsDispatchWorker.on("stalled", () => recorder.jobStalled("company_sheets"));
    ghlAssociationDispatchWorker.on("stalled", () => recorder.jobStalled("ghl_association"));
    recorder.startHeartbeat();
    logger.info("ops_instrumentation.started");
  })
  .catch((err) => {
    logger.error("ops_instrumentation.start_failed", {
      error: err instanceof Error ? err.message : String(err),
    });
  });

async function shutdown(signal: string) {
  opsRecorder.stopHeartbeat();
  stopRuntimeDiagnostics();
  logger.info("Worker shutting down", { signal });
  await metaWorker.close();
  await bulkImportWorker.close();
  await fulfillmentShadowWorker.close();
  await facetsSupplyRebuildWorker.close();
  await metaLeadgenFetchWorker.close();
  await consumerAgeBirthdaySweepWorker.close();
  await companySheetsDispatchWorker.close();
  await ghlAssociationDispatchWorker.close();
  await externalWebhookDeliveryWorker.close();
  await externalWebhookNoticeWorker.close();
  await ghlLeadNoticeWorker.close();
  await deliveryHealthMonitorWorker.close();
  await opsHealthSnapshotWorker.close();
  await flushLogger();
  process.exit(0);
}

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    void shutdown(sig);
  });
}