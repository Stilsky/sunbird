// Port of Vencord/Equicord CopyUserURLs: copies `<https://discord.com/users/{id}>`.

phoenix.ui.addMessageAction({
  label: "Copy User URL",
  icon: "message.actions.copy_link",
  visible: (ctx) => Boolean(ctx.message?.author?.id),
  onPress(ctx) {
    const id = ctx.message?.author?.id;
    if (!id) return;
    phoenix.ui.copy(`<https://discord.com/users/${id}>`);
    phoenix.ui.toast("Copied User URL");
  },
});
