// Cron-triggered (pg_cron+pg_net, same CRON_SECRET-via-Vault pattern as
// publish-scheduled-posts, see CLAUDE.md), on its own less-frequent
// schedule since comment monitoring is less time-sensitive than
// publishing. Pulls ALL recent activity on every connected Facebook Page
// and Instagram account -- not just posts scheduled through this app --
// into platform_posts/comments, matching against posts.platform_post_id
// to flag which discovered posts were actually published through us.

import { GRAPH_VERSION } from "../_shared/meta.ts";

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
  const upsertHeaders = { ...dbHeaders, "Prefer": "resolution=merge-duplicates" };

  const results: Record<string, string> = {};

  try {
    const [acctsRes, ownIdsRes] = await Promise.all([
      fetch(`${supabaseUrl}/rest/v1/social_accounts?select=client_id,platform,page_id,ig_user_id,page_access_token`, {
        headers: dbHeaders,
      }),
      fetch(`${supabaseUrl}/rest/v1/posts?platform_post_id=not.is.null&select=platform_post_id`, {
        headers: dbHeaders,
      }),
    ]);
    if (!acctsRes.ok) return new Response("Failed to load social_accounts", { status: 502 });
    const accounts: any[] = await acctsRes.json();
    const ownIds = new Set(
      (ownIdsRes.ok ? await ownIdsRes.json() : []).map((p: any) => p.platform_post_id),
    );

    for (const acct of accounts) {
      const key = `${acct.client_id}:${acct.platform}`;
      try {
        if (acct.platform === "facebook") {
          const postsUrl = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/${acct.page_id}/posts`);
          postsUrl.searchParams.set(
            "fields",
            "id,message,created_time,permalink_url,full_picture,likes.summary(true),comments.summary(true),shares",
          );
          postsUrl.searchParams.set("access_token", acct.page_access_token);
          postsUrl.searchParams.set("limit", "25");
          const postsRes = await fetch(postsUrl);
          const postsJson = await postsRes.json();
          if (!postsRes.ok || !postsJson.data) {
            results[key] = `posts fetch failed: ${JSON.stringify(postsJson).slice(0, 200)}`;
            continue;
          }

          let commentCount = 0;
          for (const p of postsJson.data) {
            await fetch(`${supabaseUrl}/rest/v1/platform_posts?on_conflict=id`, {
              method: "POST",
              headers: upsertHeaders,
              body: JSON.stringify({
                id: p.id,
                client_id: acct.client_id,
                platform: "facebook",
                message: p.message || null,
                permalink_url: p.permalink_url || null,
                thumbnail_url: p.full_picture || null,
                created_time: p.created_time || null,
                like_count: p.likes?.summary?.total_count || 0,
                comments_count: p.comments?.summary?.total_count || 0,
                share_count: p.shares?.count || 0,
                is_own_post: ownIds.has(p.id),
                synced_at: new Date().toISOString(),
              }),
            });

            const commentsUrl = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/${p.id}/comments`);
            commentsUrl.searchParams.set("fields", "id,from,message,created_time");
            commentsUrl.searchParams.set("access_token", acct.page_access_token);
            const commentsRes = await fetch(commentsUrl);
            const commentsJson = await commentsRes.json();
            if (commentsRes.ok && commentsJson.data) {
              for (const c of commentsJson.data) {
                await fetch(`${supabaseUrl}/rest/v1/comments?on_conflict=id`, {
                  method: "POST",
                  headers: upsertHeaders,
                  body: JSON.stringify({
                    id: c.id,
                    platform_post_id: p.id,
                    client_id: acct.client_id,
                    platform: "facebook",
                    author_name: c.from?.name || null,
                    message: c.message || null,
                    created_time: c.created_time || null,
                    synced_at: new Date().toISOString(),
                  }),
                });
                commentCount++;
              }
            }
          }
          results[key] = `synced ${postsJson.data.length} posts, ${commentCount} comments`;
        } else if (acct.platform === "instagram" && acct.ig_user_id) {
          const mediaUrl = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/${acct.ig_user_id}/media`);
          mediaUrl.searchParams.set("fields", "id,caption,timestamp,permalink,like_count,comments_count");
          mediaUrl.searchParams.set("access_token", acct.page_access_token);
          mediaUrl.searchParams.set("limit", "25");
          const mediaRes = await fetch(mediaUrl);
          const mediaJson = await mediaRes.json();
          if (!mediaRes.ok || !mediaJson.data) {
            results[key] = `media fetch failed: ${JSON.stringify(mediaJson).slice(0, 200)}`;
            continue;
          }

          let commentCount = 0;
          for (const m of mediaJson.data) {
            await fetch(`${supabaseUrl}/rest/v1/platform_posts?on_conflict=id`, {
              method: "POST",
              headers: upsertHeaders,
              body: JSON.stringify({
                id: m.id,
                client_id: acct.client_id,
                platform: "instagram",
                message: m.caption || null,
                permalink_url: m.permalink || null,
                thumbnail_url: null,
                created_time: m.timestamp || null,
                like_count: m.like_count || 0,
                comments_count: m.comments_count || 0,
                share_count: 0,
                is_own_post: ownIds.has(m.id),
                synced_at: new Date().toISOString(),
              }),
            });

            const commentsUrl = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/${m.id}/comments`);
            commentsUrl.searchParams.set("fields", "id,username,text,timestamp");
            commentsUrl.searchParams.set("access_token", acct.page_access_token);
            const commentsRes = await fetch(commentsUrl);
            const commentsJson = await commentsRes.json();
            if (commentsRes.ok && commentsJson.data) {
              for (const c of commentsJson.data) {
                await fetch(`${supabaseUrl}/rest/v1/comments?on_conflict=id`, {
                  method: "POST",
                  headers: upsertHeaders,
                  body: JSON.stringify({
                    id: c.id,
                    platform_post_id: m.id,
                    client_id: acct.client_id,
                    platform: "instagram",
                    author_name: c.username || null,
                    message: c.text || null,
                    created_time: c.timestamp || null,
                    synced_at: new Date().toISOString(),
                  }),
                });
                commentCount++;
              }
            }
          }
          results[key] = `synced ${mediaJson.data.length} posts, ${commentCount} comments`;
        }
      } catch (e) {
        results[key] = `error: ${e instanceof Error ? e.message : String(e)}`;
      }
    }

    return new Response(JSON.stringify({ accounts: accounts.length, results }, null, 2), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (e) {
    return new Response(
      JSON.stringify({ error: e instanceof Error ? e.message : String(e), results }),
      { status: 500 },
    );
  }
});
