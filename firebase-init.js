/* ============================================================
   firebase-init.js
   ------------------------------------------------------------
   封裝 Firebase（Google 登入 + Firestore 資料庫）為 window.fbApi：
   1. 僅允許 @lwcps.edu.hk 教師帳號登入，封鎖學生帳號（s+數字@lwcps.edu.hk）。
   2. 管理員權限改用 Email 白名單（核心管理員 + Firestore settings/admins），
      登入後自動辨識，無須共用靜態密碼。
   3. 學生名單與課外活動名單改用「按學年打包」集合（studentRosterPacks /
      clubRosterPacks，每學年僅 1 份文件），大幅降低 Firestore 讀取配額，
      並自動向下相容舊散裝集合（studentRosters / clubRosters），提供一鍵升級。
   4. 獲獎記錄與設定改為精準文件讀寫，不再整庫深拷貝比對。
   ============================================================ */
(function(){
  var ALLOWED_DOMAIN = 'lwcps.edu.hk';
  var CORE_ADMIN_EMAILS = ['wywong@lwcps.edu.hk'];

  if (!window.FIREBASE_CONFIG){
    console.error('[firebase-init] 找不到 window.FIREBASE_CONFIG，請檢查 firebase-config.js。');
  }

  firebase.initializeApp(window.FIREBASE_CONFIG || {});
  var auth = firebase.auth();
  var db = firebase.firestore();

  var provider = new firebase.auth.GoogleAuthProvider();
  provider.setCustomParameters({ hd: ALLOWED_DOMAIN });

  function normalizeEmail(email){
    return String(email || '').trim().toLowerCase();
  }

  function isStudentEmail(email){
    var e = normalizeEmail(email);
    return /^s[0-9]+@lwcps\.edu\.hk$/.test(e);
  }

  function isAllowedEmail(email){
    var e = normalizeEmail(email);
    var suffix = '@' + ALLOWED_DOMAIN;
    if (e.length <= suffix.length || e.slice(-suffix.length) !== suffix) return false;
    if (isStudentEmail(e)) return false;
    return true;
  }

  function isCoreAdminEmail(email){
    return CORE_ADMIN_EMAILS.indexOf(normalizeEmail(email)) !== -1;
  }

  function isAdminEmail(email, extraEmails){
    var e = normalizeEmail(email);
    if (!e || !isAllowedEmail(e)) return false;
    if (isCoreAdminEmail(e)) return true;
    var list = Array.isArray(extraEmails) ? extraEmails : [];
    for (var i = 0; i < list.length; i++){
      if (normalizeEmail(list[i]) === e) return true;
    }
    return false;
  }

  function signIn(){
    return auth.signInWithPopup(provider).then(function(result){
      var email = result.user && result.user.email;
      if (isStudentEmail(email)){
        return auth.signOut().then(function(){
          var err = new Error('此系統只供教師使用，學生帳號無法登入，請改用教師 @' + ALLOWED_DOMAIN + ' 帳號。');
          err.code = 'student-blocked';
          throw err;
        });
      }
      if (!isAllowedEmail(email)){
        return auth.signOut().then(function(){
          var err = new Error('請使用教師 @' + ALLOWED_DOMAIN + ' 帳號登入。');
          err.code = 'wrong-domain';
          throw err;
        });
      }
      return result.user;
    });
  }

  function signOutUser(){
    return auth.signOut();
  }

  function onAuthChange(cb){
    return auth.onAuthStateChanged(function(user){
      if (user && !isAllowedEmail(user.email)){
        var blockedMsg = isStudentEmail(user.email)
          ? '此系統只供教師使用，學生帳號無法登入，請改用教師 @' + ALLOWED_DOMAIN + ' 帳號。'
          : '請使用教師 @' + ALLOWED_DOMAIN + ' 帳號登入。';
        auth.signOut().catch(function(){});
        cb(null, blockedMsg);
        return;
      }
      cb(user, null);
    });
  }

  /* ---------------- 讀取與即時監聽 ---------------- */

  function flattenPacks(snap){
    var all = [];
    snap.forEach(function(doc){
      var data = doc.data() || {};
      var year = data.schoolYear || doc.id;
      var rows = Array.isArray(data.rows) ? data.rows : [];
      rows.forEach(function(r){
        if (!r) return;
        if (!r.schoolYear) r.schoolYear = year;
        all.push(r);
      });
    });
    return all;
  }

  // 優先讀取按學年打包的 studentRosterPacks / clubRosterPacks（每學年 1 read）；
  // 若尚未打包則自動退回舊散裝集合 studentRosters / clubRosters 確保無縫運作。
  function loadRosters(){
    var result = {
      studentRosters: [],
      clubRosters: [],
      usingLegacyStudent: false,
      usingLegacyClub: false,
      legacyStudentCount: 0,
      legacyClubCount: 0,
      studentPackYears: [],
      clubPackYears: []
    };

    var pStudent = db.collection('studentRosterPacks').get().then(function(packSnap){
      if (!packSnap.empty){
        packSnap.forEach(function(d){ result.studentPackYears.push(d.id); });
        result.studentRosters = flattenPacks(packSnap);
        return;
      }
      return db.collection('studentRosters').get().then(function(legSnap){
        var arr = [];
        legSnap.forEach(function(d){ arr.push(d.data()); });
        result.studentRosters = arr;
        result.legacyStudentCount = arr.length;
        result.usingLegacyStudent = arr.length > 0;
      });
    });

    var pClub = db.collection('clubRosterPacks').get().then(function(packSnap){
      if (!packSnap.empty){
        packSnap.forEach(function(d){ result.clubPackYears.push(d.id); });
        result.clubRosters = flattenPacks(packSnap);
        return;
      }
      return db.collection('clubRosters').get().then(function(legSnap){
        var arr = [];
        legSnap.forEach(function(d){ arr.push(d.data()); });
        result.clubRosters = arr;
        result.legacyClubCount = arr.length;
        result.usingLegacyClub = arr.length > 0;
      });
    });

    return Promise.all([pStudent, pClub]).then(function(){ return result; });
  }

  // 即時監聽僅掛載在 records（~163 筆）、settings/config（1 筆）、settings/admins（1 筆），
  // 學生與課外活動名單則以打包格式一次性讀取，總讀取量減少 >90%。
  function startSession(handlers){
    var onErr = handlers.error || function(err){ console.error('[firebase] 同步失敗', err); };
    var unsub = [];

    unsub.push(db.collection('records').onSnapshot(function(snap){
      var arr = [];
      snap.forEach(function(d){ arr.push(d.data()); });
      handlers.records(arr);
    }, onErr));

    unsub.push(db.collection('settings').doc('config').onSnapshot(function(doc){
      handlers.settings(doc.exists ? doc.data() : null);
    }, onErr));

    unsub.push(db.collection('settings').doc('admins').onSnapshot(function(doc){
      var data = doc.exists ? doc.data() : null;
      var emails = (data && Array.isArray(data.emails)) ? data.emails.map(normalizeEmail).filter(Boolean) : [];
      handlers.admins(emails);
    }, onErr));

    loadRosters().then(function(rosterRes){
      handlers.rosters(rosterRes);
    }).catch(onErr);

    return function stopAll(){ unsub.forEach(function(u){ u(); }); };
  }

  /* ---------------- 精準寫入操作 ---------------- */

  function chunkArray(arr, size){
    var out = [];
    for (var i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
    return out;
  }

  function commitOps(ops){
    if (!ops.length) return Promise.resolve();
    var chunks = chunkArray(ops, 400);
    var p = Promise.resolve();
    chunks.forEach(function(c){
      p = p.then(function(){
        var batch = db.batch();
        c.forEach(function(op){
          if (op.type === 'set') batch.set(op.ref, op.data);
          else if (op.type === 'delete') batch.delete(op.ref);
        });
        return batch.commit();
      });
    });
    return p;
  }

  function saveRecord(rec){
    return db.collection('records').doc(rec.id).set(rec);
  }

  function saveRecordsBatch(recs){
    var ops = (recs || []).map(function(r){
      return { ref: db.collection('records').doc(r.id), type: 'set', data: r };
    });
    return commitOps(ops);
  }

  function deleteRecord(id){
    return db.collection('records').doc(id).delete();
  }

  function deleteRecordsBatch(ids){
    var ops = (ids || []).map(function(id){
      return { ref: db.collection('records').doc(id), type: 'delete' };
    });
    return commitOps(ops);
  }

  function saveSettings(settingsObj){
    return db.collection('settings').doc('config').set(settingsObj);
  }

  function saveAdmins(emails, updatedBy){
    var seen = {}, clean = [];
    CORE_ADMIN_EMAILS.concat(emails || []).forEach(function(e){
      var n = normalizeEmail(e);
      if (n && isAllowedEmail(n) && !seen[n]){
        seen[n] = true;
        clean.push(n);
      }
    });
    return db.collection('settings').doc('admins').set({
      emails: clean,
      updatedAt: new Date().toISOString(),
      updatedBy: normalizeEmail(updatedBy)
    });
  }

  function saveStudentRosterYear(year, rows, updatedBy){
    var ref = db.collection('studentRosterPacks').doc(String(year));
    if (!rows || !rows.length) return ref.delete();
    return ref.set({
      schoolYear: String(year),
      rows: rows,
      updatedAt: new Date().toISOString(),
      updatedBy: normalizeEmail(updatedBy)
    });
  }

  function saveClubRosterYear(year, rows, updatedBy){
    var ref = db.collection('clubRosterPacks').doc(String(year));
    if (!rows || !rows.length) return ref.delete();
    return ref.set({
      schoolYear: String(year),
      rows: rows,
      updatedAt: new Date().toISOString(),
      updatedBy: normalizeEmail(updatedBy)
    });
  }

  // 一鍵打包舊散裝名單至按學年 Pack 文件，並可選擇清除舊散裝文件
  function packAllRosters(studentRosters, clubRosters, updatedBy, deleteLegacy){
    var ops = [];
    var now = new Date().toISOString();
    var by = normalizeEmail(updatedBy);

    var stuByYear = {};
    (studentRosters || []).forEach(function(r){
      var y = String(r.schoolYear || '').trim();
      if (!y) return;
      if (!stuByYear[y]) stuByYear[y] = [];
      stuByYear[y].push(r);
    });
    Object.keys(stuByYear).forEach(function(y){
      ops.push({
        ref: db.collection('studentRosterPacks').doc(y),
        type: 'set',
        data: { schoolYear: y, rows: stuByYear[y], updatedAt: now, updatedBy: by }
      });
    });

    var clubByYear = {};
    (clubRosters || []).forEach(function(r){
      var y = String(r.schoolYear || '').trim();
      if (!y) return;
      if (!clubByYear[y]) clubByYear[y] = [];
      clubByYear[y].push(r);
    });
    Object.keys(clubByYear).forEach(function(y){
      ops.push({
        ref: db.collection('clubRosterPacks').doc(y),
        type: 'set',
        data: { schoolYear: y, rows: clubByYear[y], updatedAt: now, updatedBy: by }
      });
    });

    return commitOps(ops).then(function(){
      if (!deleteLegacy) return { packedStudentYears: Object.keys(stuByYear).length, packedClubYears: Object.keys(clubByYear).length, deletedLegacy: 0 };
      return cleanupLegacyRosters().then(function(delRes){
        return {
          packedStudentYears: Object.keys(stuByYear).length,
          packedClubYears: Object.keys(clubByYear).length,
          deletedLegacy: delRes.deletedStudent + delRes.deletedClub
        };
      });
    });
  }

  // 檢查並刪除舊散裝集合 studentRosters / clubRosters 內的文件（可指定單一學年或全部）
  function cleanupLegacyRosters(onlyYear){
    var qStu = onlyYear
      ? db.collection('studentRosters').where('schoolYear', '==', String(onlyYear)).get()
      : db.collection('studentRosters').get();
    var qClub = onlyYear
      ? db.collection('clubRosters').where('schoolYear', '==', String(onlyYear)).get()
      : db.collection('clubRosters').get();

    return Promise.all([qStu, qClub]).then(function(snaps){
      var ops = [];
      var delStu = 0, delClub = 0;
      snaps[0].forEach(function(d){ ops.push({ ref: d.ref, type: 'delete' }); delStu++; });
      snaps[1].forEach(function(d){ ops.push({ ref: d.ref, type: 'delete' }); delClub++; });
      return commitOps(ops).then(function(){
        return { deletedStudent: delStu, deletedClub: delClub };
      });
    });
  }

  window.fbApi = {
    ALLOWED_DOMAIN: ALLOWED_DOMAIN,
    CORE_ADMIN_EMAILS: CORE_ADMIN_EMAILS,
    normalizeEmail: normalizeEmail,
    isStudentEmail: isStudentEmail,
    isAllowedEmail: isAllowedEmail,
    isCoreAdminEmail: isCoreAdminEmail,
    isAdminEmail: isAdminEmail,
    signIn: signIn,
    signOut: signOutUser,
    onAuthChange: onAuthChange,
    startSession: startSession,
    loadRosters: loadRosters,
    saveRecord: saveRecord,
    saveRecordsBatch: saveRecordsBatch,
    deleteRecord: deleteRecord,
    deleteRecordsBatch: deleteRecordsBatch,
    saveSettings: saveSettings,
    saveAdmins: saveAdmins,
    saveStudentRosterYear: saveStudentRosterYear,
    saveClubRosterYear: saveClubRosterYear,
    packAllRosters: packAllRosters,
    cleanupLegacyRosters: cleanupLegacyRosters,
    currentUser: function(){ return auth.currentUser; }
  };
})();
