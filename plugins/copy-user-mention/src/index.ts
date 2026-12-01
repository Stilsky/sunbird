// Port of Equicord CopyUserMention: copies `<@{id}>`.

phoenix.ui.addMessageAction({
  label: "Copy User Mention",
  icon: "message.actions.copy_id",
  visible: (ctx) => Boolean(ctx.message?.author?.id),
  onPress(ctx) {
    const id = ctx.message?.author?.id;
    if (!id) return;
    phoenix.ui.copy(`<@${id}>`);
    phoenix.ui.toast("Copied User Mention");
  },
});
