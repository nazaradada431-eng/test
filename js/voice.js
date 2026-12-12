/* SafePoint — голосові підказки українською.
 * 1) Офлайн-аудіо (js/voice-pack.js + audio/*.wav, згенеровано tools/gen_voice.py синтезатором Piper):
 *    працює в будь-якому браузері без інтернету — фрази склеюються з фрагментів.
 * 2) Якщо фрагмента немає в пакеті — український голос браузера (Edge: Ostap/Polina, macOS/iOS: Lesya,
 *    Android: Google TTS). Інші мови НЕ використовуються, щоб не читати українську чужим голосом.
 */
(function (G) {
  const SP = G.SP;
  let cur = null, token = 0;
  const pack = () => G.SP_VOICE_PACK || null;
  function ukVoice() {
    if (!('speechSynthesis' in G)) return null;
    const vs = speechSynthesis.getVoices().filter(v => /^uk/i.test(v.lang));
    return vs.find(v => /natural|online|google|lesya|polina|ostap/i.test(v.name)) || vs[0] || null;
  }
  SP.voiceStatus = function () {
    const p = pack(), v = ukVoice();
    if (p) return { mode: 'pack', label: 'офлайн-аудіо (' + Object.keys(p.files).length + ' фраз)' + (v ? ' + ' + v.name : '') };
    if (v) return { mode: 'browser', label: 'голос браузера: ' + v.name };
    return { mode: 'none', label: 'немає українського голосу' };
  };
  SP.stopVoice = function () {
    token++;
    if (cur) { cur.pause(); cur = null; }
    if ('speechSynthesis' in G) speechSynthesis.cancel();
  };
  // parts — масив фрагментів (step.say) або звичайний текст
  SP.say = function (parts) {
    SP.stopVoice();
    const my = token;
    const arr = (Array.isArray(parts) ? parts : [SP.spoken(parts)]).filter(Boolean);
    const p = pack();
    if (p && arr.every(x => p.files[x])) {
      let i = 0;
      const next = () => {
        if (my !== token || i >= arr.length) return;
        cur = new Audio(p.base + p.files[arr[i++]]);
        cur.onended = () => setTimeout(next, 70);
        cur.play().catch(() => {});
      };
      next();
      return 'pack';
    }
    const v = ukVoice();
    if (v) {
      const u = new SpeechSynthesisUtterance(arr.join(', ').replace(/\.,/g, '.'));
      u.voice = v; u.lang = v.lang; u.rate = 0.95;
      speechSynthesis.speak(u);
      return 'browser';
    }
    return 'none';
  };
  if ('speechSynthesis' in G) { speechSynthesis.getVoices(); speechSynthesis.onvoiceschanged = () => { if (G.SP_onVoices) G.SP_onVoices(); }; }
})(window);
