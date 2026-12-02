(function () {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  var section = document.querySelector('[data-comments-section]');
  if (!section || section.__rppCommentsMounted) return;
  section.__rppCommentsMounted = true;

  var slug = (section.getAttribute('data-comments-slug') || '').trim();
  var apiUrl = (section.getAttribute('data-comments-api') || '').trim().replace(/\/+$/, '');
  if (!slug) return;

  var listEl = section.querySelector('[data-comments-list]');
  var countEl = section.querySelector('[data-comments-count]');
  var previewBadgeEl = section.querySelector('[data-comments-local-badge]');
  var pausedEl = section.querySelector('[data-comments-paused]');
  var formEl = section.querySelector('[data-comments-form]');
  var nameInput = formEl ? formEl.querySelector('input[name="authorName"]') : null;
  var bodyInput = formEl ? formEl.querySelector('textarea[name="body"]') : null;
  var hpInput = formEl ? formEl.querySelector('input[name="website"]') : null;
  var submitBtn = formEl ? formEl.querySelector('[data-comments-submit]') : null;
  var feedbackEl = section.querySelector('[data-comments-feedback]');

  if (!listEl || !formEl || !nameInput || !bodyInput || !submitBtn) return;

  var host = (window.location && window.location.hostname) || '';
  var isLocalhost = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  var currentCount = 0;
  var currentChallenge = null;

  function formatIsoDate(iso) {
    if (typeof iso === 'string' && iso.length >= 10) {
      return iso.slice(0, 10);
    }
    return new Date().toISOString().slice(0, 10);
  }

  function updateCount(n) {
    currentCount = n;
    if (countEl) {
      countEl.textContent = String(n);
    }
  }

  function createCommentNode(item) {
    var article = document.createElement('article');
    article.className = 'entry-comment-item' + (item.isAuthor ? ' is-author' : '');
    if (item.id) {
      article.setAttribute('data-comment-id', String(item.id));
    }

    var meta = document.createElement('div');
    meta.className = 'entry-comment-meta';

    var who = document.createElement('div');
    who.className = 'entry-comment-who';

    var authorSpan = document.createElement('span');
    authorSpan.className = 'entry-comment-author';
    authorSpan.textContent = String(item.authorName || '');
    who.appendChild(authorSpan);

    if (item.isAuthor) {
      var badge = document.createElement('span');
      badge.className = 'entry-comment-badge';
      badge.textContent = 'AUTHOR';
      who.appendChild(badge);
    }

    var timeEl = document.createElement('time');
    timeEl.className = 'entry-comment-date';
    var dateStr = formatIsoDate(item.createdAt);
    timeEl.setAttribute('datetime', String(item.createdAt || dateStr));
    timeEl.textContent = dateStr;

    meta.appendChild(who);
    meta.appendChild(timeEl);

    var bodyP = document.createElement('p');
    bodyP.className = 'entry-comment-body';
    bodyP.textContent = String(item.body || '');

    article.appendChild(meta);
    article.appendChild(bodyP);
    return article;
  }

  function renderList(items) {
    while (listEl.firstChild) {
      listEl.removeChild(listEl.firstChild);
    }
    var arr = Array.isArray(items) ? items : [];
    for (var i = 0; i < arr.length; i++) {
      listEl.appendChild(createCommentNode(arr[i]));
    }
    updateCount(arr.length);
  }

  function setFeedback(msg, isError) {
    if (!feedbackEl) return;
    if (!msg) {
      feedbackEl.textContent = '';
      feedbackEl.classList.remove('is-error');
      feedbackEl.hidden = true;
      return;
    }
    feedbackEl.textContent = String(msg);
    if (isError) {
      feedbackEl.classList.add('is-error');
    } else {
      feedbackEl.classList.remove('is-error');
    }
    feedbackEl.hidden = false;
  }

  function emitSubmittedEvent() {
    if (typeof window.gtag === 'function') {
      window.gtag('event', 'comment_submitted', { item_slug: slug });
    }
  }

  function isReservedLocalName(rawName) {
    var norm = rawName.toLowerCase().replace(/[\s._-]+/g, ' ').trim();
    var compact = rawName.toLowerCase().replace(/[^a-z0-9]/g, '');
    return (
      norm === 'reuben' ||
      norm === 'reuben peter-paul' ||
      norm === 'reuben peter paul' ||
      norm === 'reuben peterpaul' ||
      norm === 'scaryponens' ||
      norm === 'author' ||
      compact === 'reuben' ||
      compact === 'reubenpeterpaul' ||
      compact === 'scaryponens' ||
      compact === 'author'
    );
  }

  function countLeadingZeroBits(bytes) {
    var bits = 0;
    for (var i = 0; i < bytes.length; i++) {
      var b = bytes[i];
      if (b === 0) {
        bits += 8;
      } else {
        bits += Math.clz32(b) - 24;
        break;
      }
    }
    return bits;
  }

  function solvePowChallenge(formToken, powBits) {
    var targetBits = Number(powBits || 0);
    if (!formToken || !targetBits || targetBits <= 0) {
      return Promise.resolve('');
    }
    if (!window.crypto || !window.crypto.subtle || typeof TextEncoder === 'undefined') {
      return Promise.reject(new Error('WebCrypto is required to submit notes.'));
    }

    var encoder = new TextEncoder();
    var counter = 0;

    function nextBatch() {
      var checks = [];
      var base = counter;
      var batchSize = 64;
      counter += batchSize;
      for (var i = 0; i < batchSize; i++) {
        (function (nonceStr) {
          var data = encoder.encode(formToken + ':' + nonceStr);
          checks.push(
            window.crypto.subtle.digest('SHA-256', data).then(function (buf) {
              return countLeadingZeroBits(new Uint8Array(buf)) >= targetBits ? nonceStr : null;
            })
          );
        })(String(base + i));
      }
      return Promise.all(checks).then(function (results) {
        for (var j = 0; j < results.length; j++) {
          if (results[j] !== null) return results[j];
        }
        return nextBatch();
      });
    }

    return nextBatch();
  }

  function refreshChallenge() {
    if (!apiUrl) return Promise.resolve();
    return window
      .fetch(apiUrl + '/comments?slug=' + encodeURIComponent(slug), {
        method: 'GET',
        headers: { Accept: 'application/json' }
      })
      .then(function (res) {
        return res && res.ok ? res.json() : null;
      })
      .then(function (data) {
        if (data && data.challenge && data.challenge.formToken) {
          currentChallenge = data.challenge;
        }
        if (data && typeof data.postingPaused === 'boolean') {
          formEl.hidden = data.postingPaused;
          if (pausedEl) pausedEl.hidden = !data.postingPaused;
        }
      })
      .catch(function () {});
  }

  // Local preview mode when COMMENTS_API_URL is unset on localhost / 127.0.0.1
  if (!apiUrl) {
    if (!isLocalhost) {
      section.hidden = true;
      return;
    }

    var storageKey = 'rpp_preview_comments:' + slug;
    var localComments = [];
    try {
      var rawStored = window.sessionStorage && window.sessionStorage.getItem(storageKey);
      if (rawStored) {
        var parsed = JSON.parse(rawStored);
        if (Array.isArray(parsed)) localComments = parsed;
      }
    } catch (e) {}

    if (previewBadgeEl) previewBadgeEl.hidden = false;
    renderList(localComments);
    section.hidden = false;

    formEl.addEventListener('submit', function (ev) {
      ev.preventDefault();
      setFeedback('', false);

      if (hpInput && hpInput.value) {
        bodyInput.value = '';
        setFeedback('Note posted.', false);
        return;
      }

      var authorName = nameInput.value.trim();
      var body = bodyInput.value.replace(/\r\n?/g, '\n').trim();

      if (!authorName || authorName.length > 60 || /[\r\n]/.test(authorName)) {
        setFeedback('Name must be 1–60 characters on a single line.', true);
        return;
      }
      if (isReservedLocalName(authorName)) {
        setFeedback('That name is reserved for the author.', true);
        return;
      }
      if (!body || body.length > 2000) {
        setFeedback('Note must be between 1 and 2,000 characters.', true);
        return;
      }
      if (/<[a-z!/][\s\S]*?>/i.test(body)) {
        setFeedback('Plain text only — HTML tags are not allowed.', true);
        return;
      }
      if ((body.match(/https?:\/\/\S+|www\.\S+/gi) || []).length >= 2) {
        setFeedback('Plain text only — at most one link per note.', true);
        return;
      }

      var entry = {
        id: 'local-' + String(Date.now()),
        authorName: authorName,
        body: body,
        isAuthor: false,
        createdAt: new Date().toISOString()
      };
      localComments.push(entry);
      try {
        if (window.sessionStorage) {
          window.sessionStorage.setItem(storageKey, JSON.stringify(localComments));
        }
      } catch (e) {}

      listEl.appendChild(createCommentNode(entry));
      updateCount(currentCount + 1);
      bodyInput.value = '';
      setFeedback('Posted in local preview.', false);
      emitSubmittedEvent();
    });
    return;
  }

  // Live / configured API mode
  var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  var timeoutId = controller
    ? window.setTimeout(function () {
        controller.abort();
      }, 4000)
    : null;

  window
    .fetch(apiUrl + '/comments?slug=' + encodeURIComponent(slug), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller ? controller.signal : undefined
    })
    .then(function (res) {
      if (timeoutId) window.clearTimeout(timeoutId);
      if (!res || !res.ok) {
        throw new Error('Comments unavailable');
      }
      return res.json();
    })
    .then(function (data) {
      if (!data || !Array.isArray(data.comments)) {
        throw new Error('Malformed comments payload');
      }
      currentChallenge = data.challenge || null;
      renderList(data.comments);
      if (data.postingPaused) {
        formEl.hidden = true;
        if (pausedEl) pausedEl.hidden = false;
      } else {
        formEl.hidden = false;
        if (pausedEl) pausedEl.hidden = true;
      }
      section.hidden = false;
    })
    .catch(function () {
      if (timeoutId) window.clearTimeout(timeoutId);
      section.hidden = true;
    });

  formEl.addEventListener('submit', function (ev) {
    ev.preventDefault();
    setFeedback('', false);

    var authorName = nameInput.value.trim();
    var body = bodyInput.value.replace(/\r\n?/g, '\n').trim();
    var website = hpInput ? hpInput.value : '';

    if (!authorName || !body) {
      setFeedback('Please enter both your name and note.', true);
      return;
    }

    var formToken = currentChallenge && currentChallenge.formToken ? currentChallenge.formToken : '';
    var powBits = currentChallenge && currentChallenge.powBits ? currentChallenge.powBits : 0;

    var origBtnLabel = submitBtn.textContent || 'Post note';
    submitBtn.disabled = true;
    submitBtn.textContent = 'Posting…';

    solvePowChallenge(formToken, powBits)
      .then(function (powNonce) {
        return window.fetch(apiUrl + '/comments', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json'
          },
          body: JSON.stringify({
            slug: slug,
            authorName: authorName,
            body: body,
            website: website,
            formToken: formToken,
            powNonce: powNonce
          })
        });
      })
      .then(function (res) {
        return res
          .json()
          .catch(function () {
            return {};
          })
          .then(function (payload) {
            return { status: res.status, payload: payload || {} };
          });
      })
      .then(function (result) {
        if (result.status === 201 && result.payload.comment) {
          listEl.appendChild(createCommentNode(result.payload.comment));
          updateCount(currentCount + 1);
          bodyInput.value = '';
          setFeedback('Note posted.', false);
          emitSubmittedEvent();
          refreshChallenge();
          return;
        }
        if (result.status === 202 && result.payload && result.payload.quarantined) {
          bodyInput.value = '';
          setFeedback('Note submitted — held briefly for link/spam review.', false);
          emitSubmittedEvent();
          refreshChallenge();
          return;
        }
        if (result.status === 202) {
          bodyInput.value = '';
          setFeedback('Note posted.', false);
          return;
        }
        var errMsg =
          (result.payload && result.payload.error) ||
          'Unable to post note right now — please try again.';
        setFeedback(errMsg, true);
        if (result.status === 400 && /expired|already used/i.test(errMsg)) {
          refreshChallenge();
        }
      })
      .catch(function () {
        setFeedback('Unable to reach comment service — please try again.', true);
      })
      .finally(function () {
        submitBtn.disabled = false;
        submitBtn.textContent = origBtnLabel;
      });
  });
})();
