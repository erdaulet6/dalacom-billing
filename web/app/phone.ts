/** a Kazakhstan number while it is typed or pasted: «+7 7XX XXX XX XX», never more than 10 digits after the country code */
export function typedPhone(v: string, prev = "") {
  if (v.trim() === "+") return "+";                                        // the number is typed from scratch: «+7…»
  const plus = v.lastIndexOf("+");                                          // pasted with its own «+7» after the one in the field
  let d = (plus > 0 ? v.slice(plus) : v).replace(/\D/g, "");
  if (/\+\s*7/.test(v) || (!v.includes("+") && d.length === 11)) d = d.replace(/^7/, "");           // the country code
  d = d.replace(/^8+/, "");                                                 // «8 701 …»: no national number starts with 8
  if (d.length > 10 && d[0] === "7" && v.length - prev.length > 1) d = d.slice(1);   // «7701…» pasted after «+7»
  d = d.slice(0, 10);
  return `+7 ${[d.slice(0, 3), d.slice(3, 6), d.slice(6, 8), d.slice(8)].filter(Boolean).join(" ")}`;
}
