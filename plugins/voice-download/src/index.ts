const VOICE_FLAG = 1 << 13;

const voiceAttachment = (msg: Phoenix.Message | undefined) => {
  if (!msg?.attachments?.length) return undefined;
  const isVoice = (msg.flags & VOICE_FLAG) !== 0;
  return msg.attachments.find(
    (a) =>
      isVoice ||
      Boolean(a.waveform) ||
      a.content_type?.startsWith("audio/") ||
      /\.(ogg|mp3|wav|m4a|flac|opus)$/i.test(a.filename),
  );
};

phoenix.ui.addMessageAction({
  label: "Download voice message",
  icon: "res://ic_mana_download",
  visible: (ctx) => Boolean(voiceAttachment(ctx.message)),
  onPress(ctx) {
    const audio = voiceAttachment(ctx.message);
    if (!audio) return;
    if (phoenix.ui.openUrl) {
      phoenix.ui.openUrl(audio.url);
    } else {
      phoenix.ui.copy(audio.url);
      phoenix.ui.toast("Copied voice message link");
    }
  },
});
