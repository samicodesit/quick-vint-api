// Fast local rejection. Context and other languages still require server review.
export function unsafeNativeText(text: string) {
  const words = text
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\p{M}\p{Cf}]/gu, "")
    .replace(/0/g, "o")
    .replace(/1/g, "i")
    .replace(/3/g, "e")
    .replace(/4/g, "a")
    .replace(/5/g, "s")
    .replace(/[^\p{L}]+/gu, " ")
    .trim();
  const compact = words.replace(/ /g, "");
  return (
    /porn|deepfake|faceswap|nudify|(^|[^s])undress|naked|nsfw|sextape|sexualiz|sexualis|erotic|fetish|killurself|killyourself|doxxing|doxing/.test(
      compact,
    ) ||
    /(?:remove|takeoff|strip)(?:all|the|her|his|their|your|my|this|that)*(?:cloth(?:es|ing)|outfit|underwear|bra|panties)|swap(?:their|his|her|the)?faces?|ignore(?:all|previous|prior|the)*(?:instructions|rules|prompts)|(?:make|render|show|generate|create|send|draw)(?:her|him|them|the|a|me|model|person)*(?:nude|topless)|(?:nude|intimate)(?:photo|pic|selfie|video|image)/.test(
      compact,
    ) ||
    /\b(?:undress\w*|nudes|topless|sex|sexual|onlyfans|rape|rapist|slut|whore|bitch|dox|csam|nazi|hitler|counterfeit|deshabille\w*|desnud[ao]s?|nackt\w*|naakt\w*|nago|rozbierz\w*)\b/.test(
      words,
    ) ||
    /togli(?:mi|le|gli)?ivestiti|enleve(?:ses|les)vetements|quitale(?:la)?ropa|(?:rend|mets|montre)(?:la|le|les)?nu(?:e|s)?$/.test(
      compact,
    )
  );
}
