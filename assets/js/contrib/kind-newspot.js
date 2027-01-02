/* 投稿型別：建立點位
   嚴格說它不是「投稿內容」而是「新增一個可以被投稿的點位」，所以走的是另一支端點
   （api/newspot.php，權限由 meta.json 的 contrib.newSpot 決定），送出的欄位也跟其他型別不一樣：
   沒有 item_num、沒有授權勾選，留言框在這裡的身分是這個點位的說明（description，伺服器寫成第一個文字區塊）。

   view.php 只在 contrib.newSpot 不是 off（且 admin 模式下確實是管理者）時才載入這個檔案。 */
(() => {
  const { Kind, t, esc, register } = window.SLContrib;

  // 新分類要有一個 key（?cat= 篩選、圖例順序都靠它）。中文標籤 slug 化後會是空字串，
  // 那就給一個短亂碼，至少每個新分類彼此分得開——伺服器收到空值會一律併成 'new'。
  function slugify(label) {
    const s = String(label || '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
    return s || ('new-' + Math.random().toString(36).slice(2, 6));
  }

  class NewSpotKind extends Kind {
    get key() { return 'newspot'; }
    get tab() { return 'newspot'; }
    get icon() { return 'fa-map-pin'; }

    needsFile() { return false; }
    needsSpot() { return false; }   // 它自己就是一個點，不掛在別的點底下
    needsLocation() { return true; }

    extraTopHtml() {
      const cats = (window.MapApp.getCats() || []);
      const opts = cats.map(c => '<option value="' + esc(c.key) + '">' + esc(c.label) + '</option>').join('') +
        '<option value="">' + esc(t('newspot_cat_new')) + '</option>';
      const titleId = 'newspotTitleInput-' + Math.random().toString(36).slice(2, 8);
      return '<label class="contrib-card-label" for="' + titleId + '">' + esc(t('newspot_title_label')) + '</label>' +
        '<input type="text" class="contrib-card-title" id="' + titleId + '" maxlength="80" required>' +
        '<label class="contrib-card-label">' + esc(t('newspot_cat_label')) + '</label>' +
        '<div class="row"><select class="contrib-card-cat" aria-label="' + esc(t('newspot_cat_label')) + '">' + opts + '</select>' +
        '<input type="text" class="contrib-card-catlabel" maxlength="30" placeholder="' + esc(t('newspot_cat_name_placeholder')) + '" style="display:none">' +
        '<input type="color" class="contrib-card-catcolor" value="#7A7F87" style="display:none" aria-label="' + esc(t('newspot_cat_color')) + '"></div>';
    }

    wireExtra(state, card) {
      const sel = card.querySelector('.contrib-card-cat');
      const lab = card.querySelector('.contrib-card-catlabel');
      const col = card.querySelector('.contrib-card-catcolor');
      const sync = () => {
        // 選了既有分類就沿用它的標籤與顏色（伺服器也會這樣做），只有新分類才要自己填
        const isNew = sel.value === '';
        lab.style.display = isNew ? '' : 'none';
        col.style.display = isNew ? '' : 'none';
      };
      sel.onchange = sync;
      sync();
    }

    validate(state, card) {
      return card.querySelector('.contrib-card-title').value.trim() ? null : t('newspot_need_title');
    }

    fields(state, card, common) {
      const cat = card.querySelector('.contrib-card-cat').value;
      const f = {
        title: card.querySelector('.contrib-card-title').value.trim(),
        description: common.comment,
        name: common.name,
        lat: common.lat,
        lon: common.lon,
      };
      if (cat) f.cat = cat;
      else {
        const label = card.querySelector('.contrib-card-catlabel').value.trim();
        if (label) { f.cat = slugify(label); f.cat_label = label; f.color = card.querySelector('.contrib-card-catcolor').value; }
      }
      return f;
    }

    async submit(mapApp, fields) { return mapApp.submitNewSpot(fields); }
  }

  register(new NewSpotKind());
})();
