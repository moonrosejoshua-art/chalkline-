/* Chalkline Notifications v4 — compact, clean, reference-led */
.notifications-module,.notifications-module *{box-sizing:border-box}
.notifications-module{width:100%;padding:0 0 12px;color:#17221b;font-family:inherit}
.notifications-module button{font:inherit;letter-spacing:normal;text-transform:none;-webkit-appearance:none;appearance:none}
.n-filterbar{display:flex;align-items:center;gap:4px;margin:0 14px 12px;padding:4px;border-radius:999px;background:#fff;box-shadow:0 2px 9px rgba(24,65,42,.08)}
.n-filterbar button{flex:1;min-width:0;min-height:34px;padding:7px 5px;border:0!important;border-radius:999px;background:transparent!important;color:#647067!important;font-size:12px;font-weight:500;line-height:1.15;white-space:nowrap;box-shadow:none!important}
.n-filterbar button.is-active{background:#0e7046!important;color:#fff!important;font-weight:700}
.n-list{display:flex;flex-direction:column;gap:0;margin:0 14px;overflow:hidden;border-radius:16px;background:#fff;box-shadow:0 3px 12px rgba(28,65,43,.08)}
.n-row{position:relative;display:flex;align-items:flex-start;gap:10px;min-width:0;padding:13px 12px;border-bottom:1px solid #e8ede8;background:#fff}
.n-row:last-child{border-bottom:0}
.n-row.is-unread{background:#fbfefb}
.n-leading{display:flex;flex:0 0 38px;width:38px;min-height:36px;align-items:flex-start;justify-content:center;padding-top:1px}
.n-row-content{display:flex;flex:1;min-width:0;flex-direction:column;align-items:flex-start;gap:4px;padding-right:8px}
.n-action-icon{display:inline-flex;flex:0 0 34px;width:34px;height:34px;align-items:center;justify-content:center;border-radius:50%;background:#edf4ee;color:#0e7046}
.n-action-icon svg{display:block;width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.n-like-icon{background:transparent;color:inherit;font-size:25px;line-height:1}
.n-like-icon span{display:block;line-height:1}
.n-follow-icon{background:#050505;color:#27a65a}
.n-follow-icon svg{width:21px;height:21px;stroke-width:1.9}
.n-repost-icon,.n-save-icon{background:#e5f4e9;color:#168447}
.n-avatar{display:inline-flex;flex:0 0 36px;width:36px;height:36px;align-items:center;justify-content:center;overflow:hidden;border:2px solid #fff;border-radius:50%;background:#dce9df;color:#fff;font-size:11px;font-weight:700}
.n-avatar img{display:block;width:100%;height:100%;object-fit:cover}
.n-avatar-fallback{background:#26764d}
.n-primary-avatar{width:36px;height:36px;flex-basis:36px}
.n-like-avatars{display:flex;align-items:center;min-height:36px;padding-left:1px;margin:0 0 1px}
.n-like-avatars .n-avatar+.n-avatar{margin-left:-10px}
.n-avatar.n-more{background:#d9f1e1;color:#145d39;font-size:10px}
.n-copy{display:block;width:100%;min-width:0;color:#202922;font-size:13px;font-weight:400;line-height:1.35;overflow-wrap:anywhere;word-break:normal}
.n-copy strong{font-weight:700}
.n-preview{display:-webkit-box;width:100%;min-width:0;overflow:hidden;margin-top:1px;padding:2px 0 2px 9px;border:0;border-left:2px solid #d9e0da;border-radius:0;background:transparent;color:#68736b;font-size:12px;line-height:1.35;overflow-wrap:anywhere;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.n-comment-preview{color:#525e55}
.n-time{display:block;margin-top:1px;color:#89918b;font-size:11px;line-height:1.2}
.n-unread{position:absolute;top:13px;right:11px;width:7px;height:7px;border-radius:50%;background:#20a64b}
.n-follow-back{flex:0 0 auto;align-self:center;margin:0 0 0 2px;padding:6px 10px;border:1px solid #0e7046!important;border-radius:999px;background:#fff!important;color:#0e7046!important;font-size:10px;font-weight:650;line-height:1.1;white-space:nowrap;box-shadow:none!important}
.n-school-label{display:inline-block;padding:3px 8px;border-radius:999px;background:#dff3e6;color:#17613d;font-size:10px;font-weight:650;line-height:1.2}
.n-empty{padding:28px 16px;color:#78827a;text-align:center;font-size:13px}
@media(min-width:520px){.notifications-module{max-width:480px;margin:0 auto}.n-list{margin-left:14px;margin-right:14px}.n-row{padding:14px}.n-copy{font-size:14px}.n-preview{font-size:12px}}
@media(max-width:360px){.n-filterbar{margin-left:10px;margin-right:10px}.n-list{margin-left:10px;margin-right:10px}.n-row{gap:8px;padding:11px 9px}.n-leading{flex-basis:34px;width:34px}.n-avatar,.n-primary-avatar{width:33px;height:33px;flex-basis:33px}.n-action-icon{width:32px;height:32px;flex-basis:32px}.n-copy{font-size:12px}}
/* Integration: pinned filter bar hides on downward scroll and returns on any upward scroll. */
.n-filterbar{position:sticky;top:0;z-index:3;transition:transform .18s ease,opacity .18s ease}
.n-filterbar.is-hidden{transform:translateY(-120%);opacity:0;pointer-events:none}
.n-row[data-a="notif-row"]{cursor:pointer}
.n-row[data-a="notif-row"]:focus-visible{outline:2px solid #168447;outline-offset:-2px}
