// ============================================================
// Visites de l'atelier — Supabase Edge Function (verify_jwt = false)
// 公开动作：disponibilites（空闲时间）/ reserver（预约）/ annuler（取消）/ rappels（每日提醒）
// 管理动作（请求头 x-admin-password = 密钥 ADMIN_PASSWORD）：
//   admin_liste / admin_ajouter / admin_annuler / admin_fermer / admin_ouvrir
// 网上不付款。所有检查都在数据库函数 reserver_visite 里完成。
// ============================================================

const URL_SB = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const RESEND = Deno.env.get("RESEND_API_KEY")!;
const ADMIN_PASSWORD = Deno.env.get("ADMIN_PASSWORD") ?? "";

const SITE = "https://tools.yayascreativestudio.com";
const FROM = "Yaya's Creative Studio <reservation@yayascreativestudio.com>";
const YAYA = "contact.yayacreativestudio@gmail.com";
const ADRESSE = "10 rue Francisco Ferrer, 93170 Bagnolet";
const TEL = "06 66 89 93 57";
const PRIX: Record<string, number> = { visite: 0, test: 9.9, aprem: 38 };

type Visite = {
  id: string; formule: "visite" | "test" | "aprem"; jour: string; arrivee: number; debut: number; fin: number;
  personnes: number; sujet: string | null; nom: string; email: string; telephone: string;
  langue: "fr" | "zh" | "en"; jeton: string;
};

function cors(req: Request): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": SITE,
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-admin-password",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}
const json = (req: Request, status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), "Content-Type": "application/json" } });

async function db(path: string, method = "POST", body?: unknown, prefer = "return=representation"): Promise<any> {
  const r = await fetch(`${URL_SB}/rest/v1/${path}`, {
    method,
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", Prefer: prefer },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`db ${path.split("?")[0]} ${r.status}: ${t.slice(0, 300)}`);
  return t ? JSON.parse(t) : null;
}

async function motDePasseOk(donne: string): Promise<boolean> {
  if (!ADMIN_PASSWORD || !donne) return false;
  const h = async (s: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const [a, b] = await Promise.all([h(donne), h(ADMIN_PASSWORD)]);
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

// ---------- textes ----------
const esc = (s: string) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const hm = (m: number) => `${Math.floor(m / 60)}h${m % 60 ? String(m % 60).padStart(2, "0") : ""}`;
function dateTexte(jour: string, l: string): string {
  const loc = l === "zh" ? "zh-CN" : l === "en" ? "en-GB" : "fr-FR";
  return new Date(`${jour}T12:00:00Z`).toLocaleDateString(loc, { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
}
const euros = (n: number, l: string) => {
  const s = n.toFixed(2).replace(".00", "");
  return l === "en" ? `€${s}` : `${s.replace(".", ",")} €`;
};

const T = {
  fr: {
    nom: { visite: "Visite conseil", test: "Séance test", aprem: "Après-midi création" },
    sujet: { perles: "Perles à repasser", feutrage: "Feutrage à l'aiguille", les_deux: "Perles et feutrage" },
    sConf: "Votre réservation est confirmée", sRap: "À demain à l'atelier", sAnn: "Votre réservation est annulée",
    bonjour: (n: string) => `Bonjour ${n},`,
    iConf: "Merci pour votre réservation. Voici les détails de votre visite.",
    iRap: "Petit rappel : nous vous attendons demain à l'atelier.",
    iAnn: "Votre réservation est bien annulée. Vous pouvez en choisir une autre quand vous voulez.",
    formule: "Formule", date: "Date", heure: "Arrivée prévue", duree: "Horaire", gens: "Personnes", voir: "À voir", payer: "À régler sur place",
    gratuit: "Gratuit", quand: "à", jusque: "L'atelier est à vous de 12h30 à 19h30.", adresse: "Adresse", metro: "Métro Gallieni (ligne 3), 10 min à pied",
    arrivee: `À votre arrivée, sonnez. Sans réponse, appelez Yaya au ${TEL}.`,
    annuler: "Un empêchement ? Annulez ici", reserver: "Réserver une autre visite", ics: "Le rendez-vous est joint pour votre calendrier.", fin: "À très bientôt,",
  },
  zh: {
    nom: { visite: "看产品咨询", test: "产品测试", aprem: "自由创作下午" },
    sujet: { perles: "拼豆", feutrage: "羊毛毡", les_deux: "拼豆和羊毛毡" },
    sConf: "您的预约已确认", sRap: "明天工作室见", sAnn: "您的预约已取消",
    bonjour: (n: string) => `${n}，您好：`,
    iConf: "感谢您的预约，以下是来访详情。", iRap: "温馨提醒：明天我们在工作室等您。", iAnn: "您的预约已取消，欢迎随时重新预约。",
    formule: "来访方式", date: "日期", heure: "预计到达", duree: "时间", gens: "人数", voir: "想看", payer: "到店支付",
    gratuit: "免费", quand: "至", jusque: "工作室从 12h30 到 19h30 为您保留。", adresse: "地址", metro: "地铁 Gallieni（3 号线），步行 10 分钟",
    arrivee: `到达时请按门铃。如无人应答，请致电 Yaya：${TEL}。`,
    annuler: "来不了？点这里取消", reserver: "重新预约", ics: "附件为日历文件，可加入手机日历。", fin: "期待与您相见",
  },
  en: {
    nom: { visite: "Advice visit", test: "Test session", aprem: "Creative afternoon" },
    sujet: { perles: "Fuse beads", feutrage: "Needle felting", les_deux: "Beads and felting" },
    sConf: "Your booking is confirmed", sRap: "See you tomorrow at the studio", sAnn: "Your booking is cancelled",
    bonjour: (n: string) => `Hello ${n},`,
    iConf: "Thank you for your booking. Here are the details of your visit.", iRap: "A quick reminder: we look forward to seeing you at the studio tomorrow.", iAnn: "Your booking has been cancelled. You can choose another one whenever you like.",
    formule: "Visit", date: "Date", heure: "Expected arrival", duree: "Time", gens: "People", voir: "To see", payer: "To pay at the studio",
    gratuit: "Free", quand: "to", jusque: "The studio is yours from 12h30 to 19h30.", adresse: "Address", metro: "Gallieni metro (line 3), 10-minute walk",
    arrivee: `When you arrive, ring the bell. If there's no answer, call Yaya on ${TEL}.`,
    annuler: "Can't make it? Cancel here", reserver: "Book another visit", ics: "The appointment is attached for your calendar.", fin: "See you soon,",
  },
};

function prixTexte(v: Visite, l: "fr" | "zh" | "en"): string {
  const u = PRIX[v.formule];
  return u ? `${euros(u, l)} × ${v.personnes} = ${euros(u * v.personnes, l)}` : T[l].gratuit;
}
function details(v: Visite, l: "fr" | "zh" | "en"): string {
  const t = T[l];
  const lignes: [string, string][] = [
    [t.formule, t.nom[v.formule]],
    [t.date, dateTexte(v.jour, l)],
    [t.heure, hm(v.arrivee)],
    ...(v.formule === "aprem" ? [] : [[t.duree, `${hm(v.debut)} ${t.quand} ${hm(v.fin)}`] as [string, string]]),
    [t.gens, String(v.personnes)],
    ...(v.sujet ? [[t.voir, (t.sujet as Record<string, string>)[v.sujet]] as [string, string]] : []),
    [t.payer, prixTexte(v, l)],
  ];
  return `<table style="width:100%;border-collapse:collapse;background:#F5EFE6;border-radius:10px;margin:16px 0;">${lignes
    .map(([a, b]) => `<tr><td style="padding:8px 14px;color:#5a4f6a;">${a}</td><td style="padding:8px 14px;font-weight:700;">${esc(b)}</td></tr>`)
    .join("")}</table>${v.formule === "aprem" ? `<p style="margin:0 0 12px;">${t.jusque}</p>` : ""}`;
}
function cadre(titre: string, corps: string): string {
  return `<div style="font-family:Dosis,'Helvetica Neue',Arial,sans-serif;max-width:520px;margin:0 auto;color:#332847;line-height:1.6;font-size:16px;">
<div style="background:#332847;color:#ffffff;padding:22px;border-radius:14px 14px 0 0;font-size:21px;font-weight:700;">${titre}</div>
<div style="border:1px solid #E8E3F0;border-top:0;border-radius:0 0 14px 14px;padding:20px 22px;">${corps}</div></div>`;
}
function mailClient(v: Visite, genre: "conf" | "rap" | "ann") {
  const l = v.langue, t = T[l];
  const titre = { conf: t.sConf, rap: t.sRap, ann: t.sAnn }[genre];
  const intro = { conf: t.iConf, rap: t.iRap, ann: t.iAnn }[genre];
  const bouton = (u: string, x: string, plein: boolean) =>
    `<p style="margin:18px 0;"><a href="${u}" style="${plein ? "background:#4db8a0;padding:11px 18px;border-radius:8px;text-decoration:none;font-weight:700;" : ""}color:#332847;">${x}</a></p>`;
  const corps = `<p style="margin:0 0 8px;">${esc(t.bonjour(v.nom))}</p><p style="margin:0;">${intro}</p>${details(v, l)}` +
    (genre === "ann"
      ? bouton(`${SITE}/studio/?lang=${l}`, t.reserver, true)
      : `<p style="margin:0 0 4px;"><strong>${t.adresse}</strong> ${ADRESSE}<br>${t.metro}</p><p style="margin:12px 0;">${t.arrivee}</p>` +
        (genre === "conf" ? `<p style="margin:0;color:#5a4f6a;">${t.ics}</p>` : "") +
        bouton(`${SITE}/studio/?lang=${l}&annuler=${v.jeton}`, t.annuler, false)) +
    `<p style="margin:0;">${t.fin}<br><strong>Yaya's Creative Studio</strong></p>`;
  return { subject: `${titre} · Yaya's Creative Studio`, html: cadre(titre, corps) };
}
function ics(v: Visite): string {
  const p = (m: number) => String(Math.floor(m / 60)).padStart(2, "0") + String(m % 60).padStart(2, "0") + "00";
  // heure de Paris -> UTC, pour que l'heure soit juste dans tous les calendriers
  const utc = (m: number) => {
    const brut = Date.parse(`${v.jour}T${p(m).slice(0, 2)}:${p(m).slice(2, 4)}:00Z`);
    const h = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", hour: "2-digit", hourCycle: "h23" }).format(new Date(brut)));
    return new Date(brut - (h - Math.floor(m / 60)) * 36e5).toISOString().replace(/[-:]/g, "").replace(".000", "");
  };
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Yaya's Creative Studio//Visites//FR", "METHOD:PUBLISH", "BEGIN:VEVENT",
    `UID:${v.id}@yayascreativestudio.com`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "")}`,
    `DTSTART:${utc(v.arrivee)}`, `DTEND:${utc(v.fin)}`,
    `SUMMARY:${T[v.langue].nom[v.formule]} · Yaya's Creative Studio`,
    `LOCATION:${ADRESSE.replaceAll(",", "\\,")}`, "END:VEVENT", "END:VCALENDAR"].join("\r\n") + "\r\n";
}
const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

async function envoyer(m: Record<string, unknown>): Promise<boolean> {
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${RESEND}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: FROM, ...m }),
    });
    if (!r.ok) console.error("Resend:", r.status, await r.text());
    return r.ok;
  } catch (e) {
    console.error("Resend:", e);
    return false;
  }
}
const pourYaya = (v: Visite, titre: string, note = "") =>
  envoyer({
    to: [YAYA], ...(v.email ? { reply_to: v.email } : {}),
    subject: `${titre} · ${T.zh.nom[v.formule]} · ${v.jour} ${hm(v.arrivee)} · ${v.nom}`.replace(/[\r\n]+/g, " "),
    html: cadre(titre, `<p style="margin:0;"><strong>${esc(v.nom)}</strong><br>${esc(v.telephone)}<br>${esc(v.email)}</p>${details(v, "zh")}${note}
<p><a href="${SITE}/studio/?admin" style="color:#332847;">打开后台</a></p>`),
  });

// ---------- actions ----------
const jourOk = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));
const uuidOk = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s);
const parisJour = (plus = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date(Date.now() + plus * 864e5));

async function reserver(b: any, admin: boolean) {
  const r = await db("rpc/reserver_visite", "POST", {
    p_formule: String(b.formule ?? ""), p_jour: b.jour, p_arrivee: Number.isInteger(b.arrivee) ? b.arrivee : null,
    p_personnes: Number.isInteger(b.personnes) ? b.personnes : null, p_sujet: b.sujet ?? null,
    p_nom: String(b.nom ?? "").replace(/[\r\n<>]+/g, " "), p_email: String(b.email ?? ""), p_telephone: String(b.telephone ?? "").replace(/[\r\n<>]+/g, " "),
    p_langue: b.langue ?? "fr", p_admin: admin,
  });
  if (r.statut !== "ok") return { statut: r.statut };
  const v: Visite = r.visite;
  const mail = v.email
    ? await envoyer({ to: [v.email], reply_to: YAYA, ...mailClient(v, "conf"), attachments: [{ filename: "visite.ics", content: b64(ics(v)) }] })
    : true;
  if (!admin) await pourYaya(v, "新预约", mail ? "" : "<p><strong>注意：确认邮件没有发出去，请直接联系客户。</strong></p>");
  return { statut: "ok", mail };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return json(req, 405, { erreur: "POST" });
  let b: any;
  try { b = await req.json(); } catch { return json(req, 400, { erreur: "json" }); }
  const action = String(b?.action ?? "");
  try {
    if (action === "disponibilites") {
      return json(req, 200, await db("rpc/visites_occupees", "POST", { p_du: parisJour(), p_au: parisJour(60) }));
    }
    if (action === "reserver") {
      if (b.site) return json(req, 200, { statut: "ok" });          // champ piège : un robot l'a rempli
      if (!jourOk(b.jour)) return json(req, 200, { statut: "invalide" });
      return json(req, 200, await reserver(b, false));
    }
    if (action === "annuler") {
      if (!uuidOk(b.jeton)) return json(req, 200, { statut: "introuvable" });
      const r = await db("rpc/annuler_visite", "POST", { p_jeton: b.jeton });
      if (r.statut === "ok") {
        const v: Visite = r.visite;
        if (v.email) await envoyer({ to: [v.email], reply_to: YAYA, ...mailClient(v, "ann") });
        await pourYaya(v, "客户取消了预约");
      }
      return json(req, 200, { statut: r.statut });
    }
    if (action === "rappels") {
      const l: Visite[] = await db("rpc/visites_a_rappeler", "POST", {});
      for (const v of l) await envoyer({ to: [v.email], reply_to: YAYA, ...mailClient(v, "rap") });
      return json(req, 200, { statut: "ok" });
    }

    if (action.startsWith("admin_")) {
      if (!(await motDePasseOk(req.headers.get("x-admin-password") ?? ""))) {
        await new Promise((r) => setTimeout(r, 1000));
        return json(req, 401, { erreur: "mot de passe" });
      }
      const auj = parisJour();
      if (action === "admin_liste") {
        const [visites, fermetures] = await Promise.all([
          db(`studio_visites?statut=eq.confirmee&jour=gte.${auj}&order=jour,debut&select=id,formule,jour,arrivee,debut,fin,personnes,sujet,nom,email,telephone`, "GET"),
          db(`studio_fermetures?jour=gte.${auj}&order=jour`, "GET"),
        ]);
        return json(req, 200, { visites, fermetures });
      }
      if (action === "admin_ajouter") {
        if (!jourOk(b.jour)) return json(req, 200, { statut: "invalide" });
        return json(req, 200, await reserver(b, true));
      }
      if (action === "admin_annuler") {
        if (!uuidOk(b.id)) return json(req, 400, { erreur: "id" });
        const l: Visite[] = await db(`studio_visites?id=eq.${b.id}&statut=eq.confirmee`, "PATCH", { statut: "annulee", annulee_le: new Date().toISOString() });
        if (!l.length) return json(req, 200, { statut: "introuvable" });
        if (l[0].email) await envoyer({ to: [l[0].email], reply_to: YAYA, ...mailClient(l[0], "ann") });
        return json(req, 200, { statut: "ok" });
      }
      if (action === "admin_fermer" || action === "admin_ouvrir") {
        if (!jourOk(b.jour)) return json(req, 400, { erreur: "jour" });
        if (action === "admin_fermer") await db("studio_fermetures?on_conflict=jour", "POST", { jour: b.jour, note: String(b.note ?? "").slice(0, 100) }, "resolution=merge-duplicates");
        else await db(`studio_fermetures?jour=eq.${b.jour}`, "DELETE");
        return json(req, 200, { statut: "ok" });
      }
    }
    return json(req, 400, { erreur: "action" });
  } catch (e) {
    console.error(action, e);
    return json(req, 500, { erreur: "serveur" });
  }
});
