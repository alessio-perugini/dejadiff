// hueOf gives a name a hue, the same every time: letters in place of
// pictures take it, so two teams side by side are told apart.
export function hueOf(name: string) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}
