// Small standalone HTML pages served directly by the server (outside the SPA),
// reached from email links: the email-confirmation result and the password-reset
// form. They are self-contained (own CSS, and inline JS where interactive).

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function pageShell(title, innerHtml) {
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="theme-color" content="#e8651e">` +
    `<title>${esc(title)} - Carebeary</title>` +
    `<link rel="icon" type="image/png" sizes="32x32" href="/assets/images/favicon.png">` +
    `<link rel="preconnect" href="https://fonts.googleapis.com">` +
    `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>` +
    `<link href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@600;700&family=Jost:wght@400;500;600;700&display=swap" rel="stylesheet">` +
    `<style>` +
    `*{box-sizing:border-box}` +
    `body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;` +
    `font-family:"Jost",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;` +
    `color:#3a2410;background:linear-gradient(160deg,#fff8e8,#f6e8c6);}` +
    `.card{width:100%;max-width:440px;background:#fff;border:1px solid #f1e2c2;border-radius:18px;` +
    `box-shadow:0 10px 40px rgba(94,20,20,.14);padding:36px 30px;text-align:center;}` +
    `.mark{width:92px;height:92px;border-radius:50%;object-fit:cover;` +
    `box-shadow:0 0 0 3px rgba(199,154,58,.5),0 6px 18px rgba(94,20,20,.18);margin-bottom:18px;}` +
    `h1{font-family:"Cormorant Garamond",Georgia,serif;font-size:30px;font-weight:700;margin:6px 0 10px;color:#c2410c;}` +
    `p{font-size:16px;line-height:1.6;color:#5b4631;margin:0 0 20px;}` +
    `input{width:100%;padding:14px 16px;margin:0 0 12px;font-size:16px;font-family:inherit;color:#3a2410;` +
    `background:#fffdf6;border:1.5px solid #e7d3a6;border-radius:12px;}` +
    `input:focus{outline:none;border-color:#e8651e;box-shadow:0 0 0 3px rgba(232,101,30,.18);}` +
    `.btn{display:inline-block;width:100%;padding:14px 30px;border:0;border-radius:12px;cursor:pointer;` +
    `font-family:inherit;font-weight:700;font-size:16px;color:#fff6e6;text-decoration:none;` +
    `background:linear-gradient(180deg,#e8651e,#c2410c);box-shadow:0 6px 16px rgba(194,65,12,.35);}` +
    `.btn:disabled{opacity:.6;cursor:default;}` +
    `.msg{display:none;color:#c0392b;font-size:14px;margin:0 0 12px;text-align:left;}` +
    `.ok-color{color:#2e7d32;}` +
    `</style></head><body><div class="card">` +
    `<img class="mark" src="/assets/images/logo.png" alt="Carebeary">` +
    innerHtml +
    `</div></body></html>`
  );
}

/**
 * Renders the page shown after a user clicks the email-confirmation link.
 * @param {{ok:boolean, message:string}} params
 */
export function verificationResultPage({ ok, message }) {
  const heading = ok ? 'Email confirmed' : 'Confirmation failed';
  const sub = ok
    ? 'Your account is now active. You can sign in and begin Getting Things Done.'
    : esc(message || 'This confirmation link is invalid or has expired.');
  const inner =
    `<h1${ok ? ' class="ok-color"' : ''}>${esc(heading)}</h1>` +
    `<p>${sub}</p>` +
    `<a class="btn" href="/#/login">Continue to Carebeary</a>`;
  return pageShell(heading, inner);
}

/**
 * Renders the interactive "choose a new password" page (linked from the reset
 * email). The form posts to POST /api/auth/reset with the token from the URL.
 */
export function passwordResetPage({ nonce = '' } = {}) {
  const inner =
    `<div id="rform-wrap">` +
    `<h1>Choose a new password</h1>` +
    `<p>Enter a new password for your Carebeary account.</p>` +
    `<form id="rform" autocomplete="on">` +
    `<input id="p1" type="password" placeholder="New password (8+ characters)" autocomplete="new-password" aria-label="New password">` +
    `<input id="p2" type="password" placeholder="Confirm new password" autocomplete="new-password" aria-label="Confirm new password">` +
    `<p id="rmsg" class="msg"></p>` +
    `<button id="rbtn" class="btn" type="submit">Set new password</button>` +
    `</form></div>` +
    `<div id="rdone" style="display:none;">` +
    `<h1 class="ok-color">Password updated</h1>` +
    `<p>Your password has been changed. You can now sign in with it.</p>` +
    `<a class="btn" href="/#/login">Go to sign in</a>` +
    `</div>` +
    `<script${nonce ? ` nonce="${nonce}"` : ''}>` +
    `(function(){` +
    `var token=new URLSearchParams(location.search).get('token');` +
    `var form=document.getElementById('rform');` +
    `var msg=document.getElementById('rmsg');` +
    `var done=document.getElementById('rdone');` +
    `var wrap=document.getElementById('rform-wrap');` +
    `function showMsg(t){msg.textContent=t;msg.style.display='block';}` +
    `if(!token){showMsg('This reset link is missing its token. Please use the link from your email.');form.style.display='none';return;}` +
    `form.addEventListener('submit',function(e){` +
    `e.preventDefault();msg.style.display='none';` +
    `var p1=document.getElementById('p1').value;var p2=document.getElementById('p2').value;` +
    `if(p1.length<8){showMsg('Password must be at least 8 characters.');return;}` +
    `if(p1!==p2){showMsg('Those passwords do not match.');return;}` +
    `var btn=document.getElementById('rbtn');btn.disabled=true;btn.textContent='Saving...';` +
    `fetch('/api/auth/reset',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:token,password:p1})})` +
    `.then(function(res){return res.json().then(function(data){return {ok:res.ok,data:data};});})` +
    `.then(function(r){if(r.ok){wrap.style.display='none';done.style.display='block';}` +
    `else{showMsg((r.data&&r.data.error)||'Could not reset your password.');btn.disabled=false;btn.textContent='Set new password';}})` +
    `.catch(function(){showMsg('Cannot reach the server. Please try again.');btn.disabled=false;btn.textContent='Set new password';});` +
    `});` +
    `})();` +
    `</script>`;
  return pageShell('Reset password', inner);
}
