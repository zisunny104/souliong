<?php
/** 後台紀錄分頁上方的點位清單。只由 manager.php 引入；整列點下去到地圖上的該點位編輯。 */
if (!isset($viewProjects)) { http_response_code(404); exit; }
require_once __DIR__ . '/spotlib.php';
require_once __DIR__ . '/oglib.php';
foreach ($viewProjects as $sp):
  $spots = spot_effective_all($cfg, $sp);
  if (!$spots) continue;
  $spMeta = json_decode((string)@file_get_contents(project_dir($cfg, $sp) . '/meta.json'), true) ?: [];
?>
  <details class="card spotlist"<?= count($viewProjects) === 1 ? ' open' : '' ?>>
    <summary><i class="fa-solid fa-map-pin"></i> <?= $esc($spMeta['title'] ?? $sp) ?> <span class="badge"><?= count($spots) ?></span></summary>
    <ul>
      <?php foreach ($spots as $s): ?>
      <li><a href="<?= $esc(Route::map($sp)) ?>?spot=<?= $esc($s['id']) ?>"><span class="badge"><?= (int)$s['num'] ?></span><span><?= $esc(souliong_og_spot_name($s)) ?></span><span class="hint"><?= $esc($s['cat_label'] ?? '') ?></span></a></li>
      <?php endforeach; ?>
    </ul>
  </details>
<?php endforeach; ?>
