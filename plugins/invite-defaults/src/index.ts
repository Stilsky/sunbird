// Direct port of Equicord InviteDefaults (exact option values).

const settings = phoenix.settings.define({
  inviteDuration: {
    type: "select",
    title: "Invite Duration",
    options: [
      { value: "0", label: "Forever" },
      { value: "1800", label: "30 minutes" },
      { value: "3600", label: "1 hour" },
      { value: "21600", label: "6 hours" },
      { value: "43200", label: "12 hours" },
      { value: "86400", label: "1 day" },
      { value: "604800", label: "7 days" },
    ],
    default: "0",
  },
  maxUses: {
    type: "select",
    title: "Invite Use Count",
    options: [
      { value: "0", label: "Infinite" },
      { value: "1", label: "1" },
      { value: "5", label: "5" },
      { value: "10", label: "10" },
      { value: "25", label: "25" },
      { value: "50", label: "50" },
      { value: "100", label: "100" },
    ],
    default: "0",
  },
  temporaryMembership: {
    type: "switch",
    title: "Temporary Membership",
    default: false,
  },
});

phoenix.discord.onRequest({ method: "POST", pathPrefix: "/channels/", pathSuffix: "/invites" }, (req) => {
  const body = req.json<Record<string, unknown>>();
  if (!body || typeof body !== "object") return;
  return {
    body: {
      ...body,
      max_age: Number(settings.inviteDuration) || 0,
      max_uses: Number(settings.maxUses) || 0,
      temporary: settings.temporaryMembership,
    },
  };
});
