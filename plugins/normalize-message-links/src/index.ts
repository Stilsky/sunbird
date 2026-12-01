const LINK = /https?:\/\/(?:canary|ptb)\.(discord(?:app)?\.com\/channels\/)/gi;

const normalize = (text: string) => text.replace(LINK, "https://$1");

const rewrite = (message: { content?: string }) => {
  if (typeof message.content !== "string") return;
  const next = normalize(message.content);
  if (next !== message.content) message.content = next;
};

phoenix.hook(phoenix.gateway.messageCreate, { before: rewrite });
phoenix.hook(phoenix.gateway.messageUpdate, { before: rewrite });
phoenix.messages.onSend((text) => {
  const next = normalize(text);
  return next === text ? undefined : next;
});
