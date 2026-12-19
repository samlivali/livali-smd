// Cron-triggered (every 5 min, via pg_cron+pg_net, see setup notes in
// CLAUDE.md). Publishes due scheduled posts to Facebook and/or Instagram.
//
// A post is publishable when EVERY platform it targets is facebook or
// instagram (anything else -- Twitter/X, LinkedIn, ... -- has no backend, so
// the whole post is left untouched rather than half-published) and it
// carries no video in any attachment (video needs a media pipeline we don't
// have). Multiple photos publish as a Facebook multi-photo post and an
// Instagram carousel (2-10 photos).
//
// Per-platform outcomes are recorded in posts.platform_results so a post that
// reached Facebook but failed on Instagram can be re-scheduled without
// double-posting: platforms already ok are skipped on the next run. Overall
// status: every platform ok -> 'posted', otherwise 'missed'.
//
// If any targeted platform has no connected account, the whole post is
// skipped BEFORE anything is published (so there are no half-published
// side effects) and stays 'scheduled', as Facebook-only posts always have.
//
// Instagram can't take an upload -- only a publicly fetchable image_url -- so
// the JPEG is put in the private `ig-publish` bucket, handed to Instagram as a
// short-lived signed URL, and deleted again afterwards.

import { GRAPH_VERSION } from "../_shared/meta.ts";

const NAIROBI_OFFSET = "+03:00";
const SUPPORTED = new Set(["facebook", "instagram"]);
const IG_BUCKET = "ig-publish";
const IG_MAX_BYTES = 8 * 1024 * 1024;
const IG_MAX_ITEMS = 10;
const IG_POLL_ATTEMPTS = 10;
const IG_POLL_DELAY_MS = 3000;

interface Account {
  platform: string;
  page_id: string;
  ig_user_id: string | null;
  page_access_token: string;
}
interface PlatformResult {
  ok: boolean;
  id?: string | null;
  error?: string;
}

function dueAtUtc(dateStr: string, timeStr: string): Date | null {
  if (!dateStr || !timeStr) return null;
  const d = new Date(`${dateStr}T${timeStr.slice(0, 5)}:00${NAIROBI_OFFSET}`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function dataUrlToBlob(dataUrl: string): Blob | null {
  const match = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl);
  if (!match) return null;
  const [, contentType, b64] = match;
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: contentType });
}

// Graph API errors look like {"error":{"message":"..."}}; fall back to the
// raw text so a failure is never silently reduced to "failed".
function graphError(body: unknown, fallback: string): string {
  const msg = (body as { error?: { message?: string } })?.error?.message;
  return msg ? msg : fallback;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface MediaItem {
  dataUrl: string;
  type: string;
  name?: string;
}

// A post's attachments in order: the first lives in media_data_url/media_type/
// media_name, the rest in media_extra (see the post_media_extra migration).
function postMedia(post: any): MediaItem[] {
  const first: MediaItem[] = post.media_data_url
    ? [{ dataUrl: post.media_data_url, type: post.media_type || "image", name: post.media_name || "" }]
    : [];
  const extra: MediaItem[] = Array.isArray(post.media_extra) ? post.media_extra : [];
  return first.concat(extra);
}

async function graphPost(path: string, params: Record<string, string>): Promise<{ ok: boolean; body: any; status: number }> {
  const res = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  return { ok: res.ok, body: await res.json().catch(() => ({})), status: res.status };
}

async function publishFacebook(post: any, acct: Account): Promise<PlatformResult> {
  const caption = (post.caption && post.caption.trim()) || post.title || "";
  const images = postMedia(post).filter((m) => m.type === "image");

  // Upload one photo with multipart `source`. `published=false` keeps it off
  // the Page until it is attached to a feed post below.
  const uploadPhoto = async (item: MediaItem, unpublished: boolean) => {
    const blob = dataUrlToBlob(item.dataUrl);
    if (!blob) return { ok: false, body: { error: { message: "unreadable media" } }, status: 0 };
    const form = new FormData();
    form.append("access_token", acct.page_access_token);
    form.append("source", blob, item.name || "image.jpg");
    if (unpublished) form.append("published", "false");
    else form.append("caption", caption);
    const res = await fetch(
      `https://graph.facebook.com/${GRAPH_VERSION}/${acct.page_id}/photos`,
      { method: "POST", body: form },
    );
    return { ok: res.ok, body: await res.json().catch(() => ({})), status: res.status };
  };

  if (images.length === 1) {
    const r = await uploadPhoto(images[0], false);
    if (!r.ok) return { ok: false, error: graphError(r.body, `facebook error ${r.status}`) };
    // /photos returns {id, post_id}. Prefer post_id so this matches the
    // "{page_id}_{post_id}" shape GET /{page-id}/posts uses, for
    // sync-platform-activity to match against.
    return { ok: true, id: r.body.post_id || r.body.id || null };
  }

  if (images.length > 1) {
    // Multi-photo post: upload each photo unpublished, then one feed post that
    // attaches them all. Photos orphaned by a mid-way failure stay invisible.
    const params: Record<string, string> = { message: caption, access_token: acct.page_access_token };
    for (let i = 0; i < images.length; i++) {
      const r = await uploadPhoto(images[i], true);
      if (!r.ok || !r.body.id) {
        return { ok: false, error: `photo ${i + 1} of ${images.length}: ${graphError(r.body, `facebook error ${r.status}`)}` };
      }
      params[`attached_media[${i}]`] = JSON.stringify({ media_fbid: r.body.id });
    }
    const feed = await graphPost(`${acct.page_id}/feed`, params);
    if (!feed.ok) return { ok: false, error: graphError(feed.body, `facebook error ${feed.status}`) };
    return { ok: true, id: feed.body.id || null };
  }

  const feed = await graphPost(`${acct.page_id}/feed`, { message: caption, access_token: acct.page_access_token });
  if (!feed.ok) return { ok: false, error: graphError(feed.body, `facebook error ${feed.status}`) };
  return { ok: true, id: feed.body.id || null };
}

async function publishInstagram(
  post: any,
  acct: Account,
  supabaseUrl: string,
  dbHeaders: Record<string, string>,
): Promise<PlatformResult> {
  if (!acct.ig_user_id) return { ok: false, error: "no Instagram account id on the connection" };
  const items = postMedia(post);
  if (!items.length || items.some((m) => m.type !== "image")) {
    return { ok: false, error: "Instagram posts need images (photos only)" };
  }
  if (items.length > IG_MAX_ITEMS) {
    return { ok: false, error: `Instagram carousels can have at most ${IG_MAX_ITEMS} photos` };
  }
  const blobs: Blob[] = [];
  for (let i = 0; i < items.length; i++) {
    const label = items.length > 1 ? `image ${i + 1}: ` : "";
    if (!items[i].dataUrl.startsWith("data:image/jpeg;base64,")) {
      return { ok: false, error: `${label}image must be a JPEG (open the post and save it again to convert)` };
    }
    const blob = dataUrlToBlob(items[i].dataUrl);
    if (!blob) return { ok: false, error: `${label}unreadable image` };
    if (blob.size > IG_MAX_BYTES) return { ok: false, error: `${label}image is over Instagram's 8 MB limit` };
    blobs.push(blob);
  }

  const caption = (post.caption && post.caption.trim()) || post.title || "";
  const token = acct.page_access_token;
  const uploadedPaths: string[] = [];
  const objectUrl = (path: string) => `${supabaseUrl}/storage/v1/object/${IG_BUCKET}/${path}`;

  // Put one JPEG in the private bucket and return a short-lived signed URL.
  const stage = async (blob: Blob, n: number): Promise<{ url?: string; error?: string }> => {
    const path = `${post.id}-${Date.now()}-${n}.jpg`;
    const upRes = await fetch(objectUrl(path), {
      method: "POST",
      headers: {
        apikey: dbHeaders.apikey,
        Authorization: dbHeaders.Authorization,
        "Content-Type": "image/jpeg",
      },
      body: blob,
    });
    if (!upRes.ok) return { error: `image upload failed (${upRes.status})` };
    uploadedPaths.push(path);

    const signRes = await fetch(`${supabaseUrl}/storage/v1/object/sign/${IG_BUCKET}/${path}`, {
      method: "POST",
      headers: dbHeaders,
      body: JSON.stringify({ expiresIn: 600 }),
    });
    const signJson = await signRes.json().catch(() => ({}));
    if (!signRes.ok || !signJson.signedURL) return { error: "could not sign the image URL" };
    const signed: string = signJson.signedURL;
    return {
      url: signed.startsWith("http")
        ? signed
        : `${supabaseUrl}${signed.startsWith("/storage/v1") ? "" : "/storage/v1"}${signed}`,
    };
  };

  // Wait until Instagram has fetched and processed a container. Photos are
  // usually instant; anything not FINISHED in ~30 s is treated as failed (an
  // unpublished container just expires by itself).
  const waitFinished = async (creationId: string): Promise<string | null> => {
    for (let i = 0; i < IG_POLL_ATTEMPTS; i++) {
      const statusRes = await fetch(
        `https://graph.facebook.com/${GRAPH_VERSION}/${creationId}?fields=status_code,status&access_token=${
          encodeURIComponent(token)
        }`,
      );
      const statusJson = await statusRes.json().catch(() => ({}));
      const code = statusJson.status_code;
      if (code === "FINISHED") return null;
      if (code === "ERROR" || code === "EXPIRED") {
        return `instagram could not process the image (${statusJson.status || code})`;
      }
      await sleep(IG_POLL_DELAY_MS);
    }
    return "instagram took too long to process the image";
  };

  try {
    let creationId: string;

    if (blobs.length === 1) {
      const staged = await stage(blobs[0], 0);
      if (!staged.url) return { ok: false, error: staged.error! };
      const created = await graphPost(`${acct.ig_user_id}/media`, {
        image_url: staged.url,
        caption,
        access_token: token,
      });
      if (!created.ok || !created.body.id) {
        return { ok: false, error: graphError(created.body, `instagram container error ${created.status}`) };
      }
      creationId = created.body.id;
      const err = await waitFinished(creationId);
      if (err) return { ok: false, error: err };
    } else {
      // Carousel: one child container per photo, then a CAROUSEL container
      // that references them and carries the caption.
      const childIds: string[] = [];
      for (let i = 0; i < blobs.length; i++) {
        const staged = await stage(blobs[i], i);
        if (!staged.url) return { ok: false, error: `image ${i + 1}: ${staged.error}` };
        const child = await graphPost(`${acct.ig_user_id}/media`, {
          image_url: staged.url,
          is_carousel_item: "true",
          access_token: token,
        });
        if (!child.ok || !child.body.id) {
          return { ok: false, error: `image ${i + 1}: ${graphError(child.body, `instagram container error ${child.status}`)}` };
        }
        const err = await waitFinished(child.body.id);
        if (err) return { ok: false, error: `image ${i + 1}: ${err}` };
        childIds.push(child.body.id);
      }
      const carousel = await graphPost(`${acct.ig_user_id}/media`, {
        media_type: "CAROUSEL",
        children: childIds.join(","),
        caption,
        access_token: token,
      });
      if (!carousel.ok || !carousel.body.id) {
        return { ok: false, error: graphError(carousel.body, `instagram carousel error ${carousel.status}`) };
      }
      creationId = carousel.body.id;
      const err = await waitFinished(creationId);
      if (err) return { ok: false, error: err };
    }

    const pub = await graphPost(`${acct.ig_user_id}/media_publish`, {
      creation_id: creationId,
      access_token: token,
    });
    if (!pub.ok || !pub.body.id) {
      return { ok: false, error: graphError(pub.body, `instagram publish error ${pub.status}`) };
    }
    return { ok: true, id: pub.body.id };
  } finally {
    // Never leave images sitting in storage, whatever happened above.
    await Promise.all(uploadedPaths.map((path) =>
      fetch(objectUrl(path), {
        method: "DELETE",
        headers: { apikey: dbHeaders.apikey, Authorization: dbHeaders.Authorization },
      }).catch(() => {})
    ));
  }
}

Deno.serve(async (req) => {
  const cronSecret = Deno.env.get("CRON_SECRET");
  if (!cronSecret || req.headers.get("x-cron-secret") !== cronSecret) {
    return new Response("Unauthorized", { status: 401 });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return new Response("Server misconfigured", { status: 500 });
  }
  const dbHeaders = {
    "Content-Type": "application/json",
    "apikey": serviceRoleKey,
    "Authorization": `Bearer ${serviceRoleKey}`,
  };

  const postsRes = await fetch(
    `${supabaseUrl}/rest/v1/posts?statuses=cs.{scheduled}&select=*`,
    { headers: dbHeaders },
  );
  if (!postsRes.ok) {
    return new Response("Failed to load posts", { status: 502 });
  }
  const posts: any[] = await postsRes.json();

  const now = new Date();
  const due = posts.filter((p) => {
    const plats: string[] = p.platforms || [];
    if (!plats.length || !plats.every((pl) => SUPPORTED.has(pl))) return false;
    if (postMedia(p).some((m) => m.type === "video")) return false;
    const dueAt = dueAtUtc(p.post_date, p.post_time);
    return dueAt !== null && dueAt <= now;
  });

  const results: Record<string, unknown> = {};

  for (const post of due) {
    try {
      const acctRes = await fetch(
        `${supabaseUrl}/rest/v1/social_accounts?client_id=eq.${
          encodeURIComponent(post.client_id)
        }&select=platform,page_id,ig_user_id,page_access_token`,
        { headers: dbHeaders },
      );
      const accts: Account[] = acctRes.ok ? await acctRes.json() : [];
      const byPlatform = new Map(accts.map((a) => [a.platform, a]));

      // Skip before publishing anything if a targeted platform isn't connected.
      const missing = (post.platforms as string[]).filter((pl) => !byPlatform.has(pl));
      if (missing.length) {
        results[post.id] = `skipped: no connected ${missing.join(" or ")} account`;
        continue;
      }

      const platformResults: Record<string, PlatformResult> = { ...(post.platform_results || {}) };

      for (const platform of post.platforms as string[]) {
        if (platformResults[platform]?.ok) continue; // already went out on an earlier run
        const acct = byPlatform.get(platform)!;
        try {
          platformResults[platform] = platform === "facebook"
            ? await publishFacebook(post, acct)
            : await publishInstagram(post, acct, supabaseUrl, dbHeaders);
        } catch (e) {
          platformResults[platform] = { ok: false, error: e instanceof Error ? e.message : String(e) };
        }
      }

      const allOk = (post.platforms as string[]).every((pl) => platformResults[pl]?.ok);
      const patchBody: Record<string, unknown> = {
        statuses: allOk ? ["posted"] : ["missed"],
        checked_at: new Date().toISOString(),
        platform_results: platformResults,
      };
      // posts.platform_post_id stays the Facebook id: sync-platform-activity
      // matches discovered Facebook posts against it.
      const fbId = platformResults.facebook?.ok ? platformResults.facebook.id : null;
      if (fbId) patchBody.platform_post_id = fbId;

      const patchRes = await fetch(
        `${supabaseUrl}/rest/v1/posts?id=eq.${encodeURIComponent(post.id)}`,
        { method: "PATCH", headers: dbHeaders, body: JSON.stringify(patchBody) },
      );

      const summary = (post.platforms as string[]).map((pl) =>
        platformResults[pl]?.ok ? `${pl}: posted` : `${pl}: ${platformResults[pl]?.error || "failed"}`
      ).join("; ");
      results[post.id] = patchRes.ok
        ? (allOk ? "posted" : `missed (${summary})`)
        : `published but status update failed (${summary})`;
    } catch (e) {
      results[post.id] = `error: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  return new Response(
    JSON.stringify({ processed: due.length, results }),
    { headers: { "Content-Type": "application/json" } },
  );
});
