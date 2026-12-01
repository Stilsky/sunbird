phoenix.commands.register({
  name: "preview",
  description: "Preview a message locally in this channel without sending it",
  execute(args, ctx) {
    if (!ctx.channelId) {
      phoenix.ui.toast("No active channel");
      return;
    }
    const text = args.trim();
    if (!text) {
      phoenix.ui.toast("Usage: /preview <message text>");
      return;
    }
    phoenix.messages.addLocal(ctx.channelId, text, { author: "Preview (local only)" });
  },
});
