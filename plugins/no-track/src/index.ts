const settings = phoenix.settings.define({
  disableAnalytics: {
    type: "switch",
    title: "Disable analytics",
    description: "Drop /science, /track, and /metrics requests",
    default: true,
  },
  disableErrorReporting: {
    type: "switch",
    title: "Disable error reporting",
    description: "Drop error-reporting and crash proxy requests",
    default: true,
  },
});

const ANALYTICS_PREFIXES = ["/science", "/track", "/metrics"];
const ERROR_PREFIXES = ["/error-reporting-proxy", "/sentry"];

for (const pathPrefix of ANALYTICS_PREFIXES) {
  phoenix.discord.onRequest({ pathPrefix }, () => (settings.disableAnalytics ? false : undefined));
}

for (const pathPrefix of ERROR_PREFIXES) {
  phoenix.discord.onRequest({ pathPrefix }, () => (settings.disableErrorReporting ? false : undefined));
}
