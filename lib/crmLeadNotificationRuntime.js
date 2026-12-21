/** QA-only CRM notification mode: internal list/read/fixture without provider transports. */
export function crmNotificationsWithoutTransport(runtime) {
  const hasQaMarker = Boolean(runtime && (runtime.staging === true || runtime.mode === 'staging'));
  if (!hasQaMarker) return false;
  const consistent = runtime.staging === true
    && runtime.mode === 'staging'
    && runtime.outboundDeliveryEnabled === false
    && runtime.backgroundJobsEnabled === false
    && runtime.pushSendEnabled === false;
  if (!consistent) {
    throw Object.assign(new Error('QA_RUNTIME_UNAVAILABLE'), { status: 503, code: 'QA_RUNTIME_UNAVAILABLE' });
  }
  return true;
}
