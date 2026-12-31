/**
 * =====================================================
 * 콜드메일 성과 트래킹 — BigQuery 자동 업데이트 + 성과 페이지 API
 *  (캠페인 × A/B × 기간 분류 버전)
 *
 *  시트 열 구성 (4행부터 데이터):
 *  A 시작일 | B 종료일 | C 분류(A/B) | D 테스트항목 | E 전송수 | F 오픈수 | G 오픈률
 *  H 사이트유입 | I 신청유입 | J 신청완료 | K 전환율 | L 제목 | M 내용 | N 불러오기(체크)
 *  O 캠페인(utm_campaign)
 *
 *  ※ 이 파일은 공개 저장소(coldmail-preview)에 있으므로 프로젝트 ID·데이터셋·
 *    비밀 키를 코드에 적지 않고 「스크립트 속성」에서 읽습니다.
 *    프로젝트 설정(⚙️) → 스크립트 속성에 아래 셋을 넣으세요.
 *      GCP_PROJECT_ID  예) 기존 스크립트의 GCP_PROJECT_ID 값
 *      GA_DATASET      예) analytics_로 시작하는 데이터셋 이름
 *      API_KEY         성과 페이지가 보내는 비밀 키 (아무 긴 문자열)
 *    설정 방법은 apps-script/README.md 에 있습니다.
 * =====================================================
 */

var PROPS          = PropertiesService.getScriptProperties();
var GCP_PROJECT_ID = PROPS.getProperty('GCP_PROJECT_ID');
var GA_DATASET     = PROPS.getProperty('GA_DATASET');
var TIMEZONE       = 'Asia/Seoul';

// utm_source: 과거는 'coldmail', 앞으로는 'kbz_mail' 로 발송되므로 둘 다 포함(IN)합니다.
var UTM_SOURCES   = ['coldmail', 'kbz_mail'];
var UTM_MEDIUM    = 'email';
var UTM_SOURCE_IN = UTM_SOURCES.map(function(s) { return "'" + s + "'"; }).join(', ');

var FIRST_ROW = 4;
var NUM_COLS  = 15;   // A~O


// ============================================================
// 시트 찾기 — gid=0 인 시트(처음 만든 시트). 없으면 첫 번째 시트.
//   웹 앱으로 불릴 때는 「활성 시트」가 없으므로 이름 대신 gid 로 찾습니다.
// ============================================================

function getDataSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheets = ss.getSheets();
  for (var i = 0; i < sheets.length; i++) {
    if (sheets[i].getSheetId() === 0) return sheets[i];
  }
  return sheets[0];
}


// ============================================================
// 메뉴에서 실행 — 결과를 팝업으로 보여 줍니다.
// ============================================================

function updateColdmailData() {
  var resultLog = runUpdate_(getDataSheet_());

  // 시간 트리거로 돌 때는 UI 가 없으므로 팝업을 띄우지 않습니다.
  try {
    var ui = SpreadsheetApp.getUi();
    if (resultLog.length === 0) ui.alert('N열에 체크된 행이 없습니다.');
    else ui.alert('[ 업데이트 결과 ]\n\n' + resultLog.join('\n'));
  } catch (e) {
    Logger.log(resultLog.join('\n'));
  }
}


// ============================================================
// 실제 업데이트 — N열 체크된 행만 BigQuery 로 다시 셉니다.
//   메뉴·트리거·성과 페이지가 모두 이 함수를 씁니다.
// ============================================================

function runUpdate_(sheet) {
  var lastRow = sheet.getLastRow();
  var resultLog = [];
  if (lastRow < FIRST_ROW) return resultLog;

  if (!GCP_PROJECT_ID || !GA_DATASET) {
    throw new Error('스크립트 속성에 GCP_PROJECT_ID 와 GA_DATASET 을 넣어 주세요.');
  }

  var rawData = sheet.getRange(FIRST_ROW, 1, lastRow - FIRST_ROW + 1, NUM_COLS).getValues();

  for (var i = 0; i < rawData.length; i++) {
    var row       = i + FIRST_ROW;
    var startDate = rawData[i][0];   // A
    var endDate   = rawData[i][1];   // B
    var category  = rawData[i][2];   // C
    var sendCount = rawData[i][4];   // E
    var openCount = rawData[i][5];   // F
    var checked   = rawData[i][13];  // N
    var campaign  = rawData[i][14];  // O

    if (!checked) continue;

    if (!startDate) {
      resultLog.push(row + '행 ⚠️ 시작일 없음 → 스킵');
      continue;
    }
    if (!String(campaign).trim()) {
      resultLog.push(row + '행 ⚠️ 캠페인(O열) 없음 → 스킵');
      continue;
    }

    var isEndDateEmpty = false;
    if (!endDate) {
      endDate = new Date();
      isEndDateEmpty = true;
    }

    var sendNum = Number(sendCount) || 0;
    var openNum = Number(openCount) || 0;

    var gVal = (sendNum === 0) ? '0' : (openNum / sendNum * 100).toFixed(1) + '%';
    sheet.getRange(row, 7).setValue(gVal);   // G: 오픈률

    var utmContent  = (String(category).trim().toUpperCase() === 'A') ? 'mail-a' : 'mail-b';
    var utmCampaign = String(campaign).trim();
    var startBQ     = Utilities.formatDate(new Date(startDate), TIMEZONE, 'yyyyMMdd');
    var endBQ       = Utilities.formatDate(new Date(endDate),   TIMEZONE, 'yyyyMMdd');

    var startLabel = Utilities.formatDate(new Date(startDate), TIMEZONE, 'M월 d일');
    var endLabel   = Utilities.formatDate(new Date(endDate), TIMEZONE, 'M월 d일')
      + (isEndDateEmpty ? '(오늘)' : '');

    var hCount = 0, iCount = 0, jCount = 0;
    try {
      hCount = getHomeVisitSessions(startBQ, endBQ, utmContent, utmCampaign);
      iCount = getFormStartSessions(startBQ, endBQ, utmContent, utmCampaign);
      jCount = getFormEndSessions(startBQ, endBQ, utmContent, utmCampaign);
    } catch (e) {
      resultLog.push(row + '행 ❌ [' + utmCampaign + '/' + utmContent + '] '
        + startLabel + ' ~ ' + endLabel + ' → BQ 오류: ' + e.message);
      sheet.getRange(row, 8).setValue('오류');
      sheet.getRange(row, 9).setValue('오류');
      sheet.getRange(row, 10).setValue('오류');
      sheet.getRange(row, 11).setValue('0');
      Utilities.sleep(300);
      continue;
    }

    sheet.getRange(row, 8).setValue(hCount);   // H: 사이트유입
    sheet.getRange(row, 9).setValue(iCount);   // I: 신청유입
    sheet.getRange(row, 10).setValue(jCount);  // J: 신청완료

    var kVal = (openNum === 0 || jCount === 0) ? '0' : (jCount / openNum * 100).toFixed(1) + '%';
    sheet.getRange(row, 11).setValue(kVal);    // K: 전환율

    resultLog.push(row + '행 ✅ [' + utmCampaign + '/' + utmContent + '] '
      + startLabel + ' ~ ' + endLabel);

    Utilities.sleep(300);
  }

  // 마지막 갱신 시각 — 성과 페이지 머리에 보여 줍니다.
  PROPS.setProperty('LAST_UPDATED', new Date().toISOString());
  return resultLog;
}


// ============================================================
// 성과 페이지 API (웹 앱)
//   GET ?key=…                 → 시트 데이터(JSON)
//   GET ?key=…&action=update   → BigQuery 갱신 후 시트 데이터(JSON)
//   배포: 배포 → 새 배포 → 웹 앱 / 실행: 나 / 액세스: 모든 사용자
// ============================================================

function doGet(e) {
  var p = (e && e.parameter) || {};
  var key = PROPS.getProperty('API_KEY');

  if (!key || p.key !== key) {
    return json_({ ok: false, error: 'unauthorized' });
  }

  try {
    var sheet = getDataSheet_();
    var log = null;
    if (p.action === 'update') {
      // 두 사람이 동시에 누르면 같은 행을 두 번 셉니다. 하나만 돌게 잠급니다.
      var lock = LockService.getScriptLock();
      if (!lock.tryLock(1000)) return json_({ ok: false, error: 'busy' });
      try { log = runUpdate_(sheet); } finally { lock.releaseLock(); }
    }
    return json_({
      ok: true,
      updatedAt: PROPS.getProperty('LAST_UPDATED'),
      log: log,
      rows: readRows_(sheet),
    });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

function readRows_(sheet) {
  var lastRow = sheet.getLastRow();
  if (lastRow < FIRST_ROW) return [];
  var values = sheet.getRange(FIRST_ROW, 1, lastRow - FIRST_ROW + 1, NUM_COLS).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var v = values[i];
    if (!v[0] && !v[2] && !v[4]) continue;   // 빈 줄
    out.push({
      row:        i + FIRST_ROW,
      start:      day_(v[0]),
      end:        day_(v[1]),
      variant:    String(v[2]).trim().toUpperCase(),
      test:       String(v[3]).trim(),
      sent:       v[4],
      opened:     v[5],
      visits:     v[7],
      formStarts: v[8],
      formEnds:   v[9],
      subject:    String(v[11]).trim(),
      content:    String(v[12]).trim(),
      checked:    v[13] === true,
      campaign:   String(v[14]).trim(),
    });
  }
  return out;
}

function day_(v) {
  if (!v) return null;
  var d = (v instanceof Date) ? v : new Date(v);
  if (isNaN(d.getTime())) return null;
  return Utilities.formatDate(d, TIMEZONE, 'yyyy-MM-dd');
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}


// ============================================================
// BigQuery 쿼리 함수 (collected_traffic_source 기반)
//   utm_campaign 에 해당하는 필드명은 manual_campaign_name 입니다.
// ============================================================

function eventsTable_() {
  return '`' + GCP_PROJECT_ID + '.' + GA_DATASET + '.events_*`';
}

function utmUsersSql_(startBQ, endBQ, utmContent, utmCampaign) {
  return `
      SELECT DISTINCT user_pseudo_id
      FROM ${eventsTable_()}
      WHERE _TABLE_SUFFIX BETWEEN '${startBQ}' AND '${endBQ}'
        AND event_name = 'session_start'
        AND collected_traffic_source.manual_source        IN (${UTM_SOURCE_IN})
        AND collected_traffic_source.manual_medium        = '${UTM_MEDIUM}'
        AND collected_traffic_source.manual_campaign_name = '${sqlStr_(utmCampaign)}'
        AND collected_traffic_source.manual_content       = '${sqlStr_(utmContent)}'`;
}

function getHomeVisitSessions(startBQ, endBQ, utmContent, utmCampaign) {
  var q = `SELECT COUNT(*) FROM (${utmUsersSql_(startBQ, endBQ, utmContent, utmCampaign)})`;
  return executeBQQuery(q);
}

function getFormStartSessions(startBQ, endBQ, utmContent, utmCampaign) {
  return joinedCount_(startBQ, endBQ, utmContent, utmCampaign, ['consult_form_start', 'demo_form_start']);
}

function getFormEndSessions(startBQ, endBQ, utmContent, utmCampaign) {
  return joinedCount_(startBQ, endBQ, utmContent, utmCampaign, ['consult_form_end', 'demo_form_end']);
}

function joinedCount_(startBQ, endBQ, utmContent, utmCampaign, events) {
  var inList = events.map(function(s) { return "'" + s + "'"; }).join(', ');
  var q = `
    WITH utm_users AS (${utmUsersSql_(startBQ, endBQ, utmContent, utmCampaign)}
    ),
    form_users AS (
      SELECT DISTINCT user_pseudo_id
      FROM ${eventsTable_()}
      WHERE _TABLE_SUFFIX BETWEEN '${startBQ}' AND '${endBQ}'
        AND event_name IN (${inList})
    )
    SELECT COUNT(DISTINCT u.user_pseudo_id)
    FROM utm_users u
    INNER JOIN form_users f ON u.user_pseudo_id = f.user_pseudo_id
  `;
  return executeBQQuery(q);
}

/** 시트에 적힌 캠페인 이름이 쿼리를 깨뜨리지 않게 따옴표를 막습니다. */
function sqlStr_(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}


// ============================================================
// BigQuery 실행 공통 함수
// ============================================================

function executeBQQuery(query) {
  var job   = BigQuery.Jobs.query({ query: query, useLegacySql: false }, GCP_PROJECT_ID);
  var jobId = job.jobReference.jobId;

  while (!job.jobComplete) {
    Utilities.sleep(1000);
    job = BigQuery.Jobs.getQueryResults(GCP_PROJECT_ID, jobId);
  }

  var rows = job.rows;
  if (rows && rows.length > 0) return parseInt(rows[0].f[0].v) || 0;
  return 0;
}


// ============================================================
// 메뉴 및 트리거 관리
// ============================================================

function onOpen() {
  SpreadsheetApp.getActiveSpreadsheet().addMenu('📊 콜드메일 추적', [
    { name: '🔄 데이터 업데이트',               functionName: 'updateColdmailData' },
    { name: '─────────────────────',             functionName: null                 },
    { name: '⏰ 매일 자동 실행 설정 (오전 9시)', functionName: 'setDailyTrigger'    },
    { name: '🗑️ 자동 실행 해제',                functionName: 'deleteTriggers'     }
  ]);
}

function setDailyTrigger() {
  deleteTriggers();
  ScriptApp.newTrigger('updateColdmailData')
    .timeBased()
    .everyDays(1)
    .atHour(9)
    .create();
  SpreadsheetApp.getActiveSpreadsheet().toast('매일 오전 9시 자동 실행 설정 완료', '⏰ 트리거', 5);
}

function deleteTriggers() {
  ScriptApp.getProjectTriggers().forEach(function(t) { ScriptApp.deleteTrigger(t); });
  SpreadsheetApp.getActiveSpreadsheet().toast('자동 실행이 해제되었습니다.', '트리거 해제', 3);
}
