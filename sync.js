/* Lampa Sync 0.2.3 — standalone, opt-in. No endpoint or account embedded. */
(function () {
    'use strict';
    if (window.__lampaSyncV1) return;
    window.__lampaSyncV1 = true;
    function defaults() { return {}; }
    function boot() {
        var L = window.Lampa, T = L.Timeline, A = L.SettingsApi;
        if (!T || !T.listener || !T.update || !T.view || !A || !L.Input) {
            L.Noty.show('Таймкоды · обновите Lampa');
            return;
        }
        var state = null, database, draft = defaults(), fields = {}, loading = true;
        var active, playingLabel, pairing, timer, busy = false, retry = false, applying = false, note = '';
        var uid = 'private_timeline', interval = 15000;
        function notify(msg) { L.Noty.show('Таймкоды · ' + msg); }
        function profile() { return T.filename ? T.filename() : 'file_view'; }
        function ready() { return state && state.profile === profile() && !state.expired; }
        function server(input) {
            var url = new URL(input.indexOf('://') < 0 ? 'https://' + input : input);
            var loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
            if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) throw Error();
            if (loopback && location.protocol === 'http:' && !window.isSecureContext && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
                throw new Error('local-address');
            }
            if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw Error();
            return url.origin;
        }
        function request(config, action, body) {
            var headers = {'Content-Type': 'application/json'};
            if (config.token) headers.Authorization = 'Bearer ' + config.token;
            var controller = window.AbortController ? new AbortController() : null;
            var opts = {method: 'POST', headers: headers, body: JSON.stringify(body),
                credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store'};
            if (controller) opts.signal = controller.signal;
            return new Promise(function (resolve, reject) {
                var timeout = setTimeout(function () {
                    if (controller) controller.abort();
                    reject(0);
                }, 10000);
                fetch(config.url + '/v1/' + action, opts).then(function (res) {
                    if (!res.ok) throw res.status;
                    return res.json();
                }).then(function (data) { clearTimeout(timeout); resolve(data); },
                        function (err) { clearTimeout(timeout); reject(err); });
            });
        }
        // Separate from Lampa.Storage and its settings export. Same-origin JS can still access IndexedDB.
        function persist() {
            if (!database) return;
            try {
                var tx = database.transaction('session', 'readwrite');
                tx.onabort = function () { notify('Не удалось записать настройки на устройство'); };
                var table = tx.objectStore('session');
                if (state) table.put(state, 'current');
                else table.delete('current');
            } catch (_) { notify('Хранилище недоступно'); }
        }
        function show() {
            var current = state || draft;
            var status = loading ? 'Подождите…' : !database ? 'Нет доступа к IndexedDB' :
                !state ? 'Отключено. Укажите адрес сервера и подключитесь по коду.' :
                state.expired ? 'Доступ отключён. Нажмите «Выйти», затем подключитесь по коду.' :
                !ready() ? 'Пауза. Открыт другой профиль Lampa.' :
                (note || 'Подключение…') + ' · В очереди ' + Object.keys(state.queue).length;
            var lines = {address: current.url || 'HTTPS-адрес вашего сервера',
                pair: state ? (state.expired ? 'Доступ отключён. Сначала нажмите «Выйти».' : 'Устройство подключено') : pairing && pairing.code ?
                    'Код '+pairing.code+' · Введите в кабинете за 5 минут. Нажмите повторно для отмены.' :
                    'Укажите адрес сервера и получите код для входа без пароля',
                sync: status,
                titles: state && state.titles === true ? 'Включено · сохранять название из карточки при просмотре' :
                    'Выключено · названия в кабинете появятся после включения на этом устройстве',
                restore: restoreStatus || 'Найти названия старых таймкодов в истории этого устройства. Перед отправкой можно проверить список.',
                iina: state && state.iina ? 'Включено · нужен плагин в IINA' :
                    'Выключено · только для Mac с внешним плеером IINA'};
            Object.keys(lines).forEach(function (name) {
                if (fields[name]) fields[name].find('.settings-param__descr').text(lines[name]);
            });
        }
        function button(key, title, description, click) {
            A.addParam({component: uid, param: {name: uid+'_'+key, type:'button'},
                field:{name:title, description:description || ' '},
                onRender:function (item) { fields[key] = item; show(); }, onChange:click});
        }
        function configure() {
            if (loading || state) return notify('Для смены адреса сначала выйдите');
            L.Input.edit({title:'Адрес сервера',value:draft.url || '',nosave:true,free:true,confirmOnly:true}, function (v) {
                if (!v || !v.trim()) return;
                try { draft.url = server(v.trim()); }
                catch (error) {
                    return notify(error.message === 'local-address' ?
                        'Для локального сервера откройте Lampa на этом компьютере через localhost' :
                        'Нужен адрес HTTPS без пути или HTTP на localhost');
                }
                show();
            });
        }
        function connected(config, token) {
            if (!/^[\w-]{43}$/.test(token)) throw Error();
            config.token = token;
            state = config; draft = defaults(); loading = false; note = '';
            persist(); show(); sync(true);
        }
        function endPair(p, message) {
            if (pairing !== p) return;
            pairing = null; clearTimeout(p.timer); loading = false;
            if (p.device && !state) request(p,'pair/cancel',{device:p.device}).catch(function () {});
            show();
            if (p.dialog && L.Select.opened() && L.Select.render().find('.selectbox__title').text() === p.dialog) {
                L.Select.close();
            }
            if (message) notify(message);
        }
        function pollPair(p) {
            if (pairing !== p) return;
            if (Date.now() >= p.deadline || p.profile !== profile()) return endPair(p,'Запрос завершён. Получите новый код.');
            function repeat() {
                if (pairing === p) p.timer = setTimeout(function () { pollPair(p); }, 4000);
            }
            request(p,'pair/poll',{device:p.device}).then(function (reply) {
                if (reply.pending) return repeat();
                if (pairing !== p || p.profile !== profile()) {
                    if (reply.token) request({url:p.url,token:reply.token},'logout',{}).catch(function () {});
                    return endPair(p);
                }
                connected({url:p.url,profile:p.profile,rev:{},queue:{},since:0},reply.token);
                endPair(p,'Устройство подключено');
            }).catch(function (err) {
                if (err === 410) endPair(p,'Код больше не действует. Получите новый код.');
                else repeat();
            });
        }
        function pairDevice() {
            if (pairing) return endPair(pairing,'Подключение отменено');
            if (state) return notify(state.expired ? 'Сначала нажмите «Выйти»' : 'Устройство уже подключено');
            if (loading || !database) return notify('Проверьте доступ к хранилищу');
            if (!draft.url) return notify('Сначала укажите адрес сервера');
            var p = pairing = {url:draft.url,profile:profile(),deadline:Date.now()+300000};
            loading = true; show();
            request(p,'pair/start',{}).then(function (reply) {
                if (pairing !== p) return;
                if (!/^[0-9]{8}$/.test(reply.code) || !/^[\w-]{43}$/.test(reply.device)) throw Error();
                p.device = reply.device;
                p.code = reply.code.slice(0,4)+' '+reply.code.slice(4);
                show();
                function cancel() {
                    p.dialog = null;
                    endPair(p,'Подключение отменено');
                    L.Controller.toggle('settings_component');
                }
                if (L.Select.render && L.Select.opened && L.Select.close) {
                    p.dialog = 'Код подключения · '+p.code;
                    L.Select.show({title:p.dialog, items:[{title:'Отменить подключение',
                        subtitle:'На телефоне или компьютере откройте кабинет на вашем сервере и нажмите «Подключить устройство». Код действует 5 минут.'}],
                        onBack:cancel, onSelect:cancel});
                } else notify('Введите код '+p.code+' в личном кабинете');
                p.timer = setTimeout(function () { pollPair(p); }, 3000);
            }).catch(function (err) {
                endPair(p,err===429?'Попробуйте через минуту':'Сервер недоступен или не поддерживает вход по коду');
            });
        }
        function confirmAction(title, fn) {
            function back() { L.Controller.toggle('settings_component'); }
            L.Select.show({title:title, items:[{title:'Отмена'}, {title:'Подтвердить', yes:true}],
                onBack:back, onSelect:function (item) { back(); if (item.yes) fn(); }});
        }
        function logout() {
            if (!state) return;
            confirmAction('Выйти и удалить ключ и очередь с устройства?', function () {
                restoreStatus = '';
                var old = state;
                state = active = playingLabel = null; note = ''; clearTimeout(timer);
                persist(); show();
                request(old, 'logout', {}).then(function () { notify('Устройство отключено'); },
                    function () { notify('Ключ удалён локально. Отзыв на сервере не подтверждён.'); });
            });
        }
        function clean(hash, data) {
            if (!data || !/^-?[1-9]\d{0,15}$/.test(String(hash))) return;
            var duration = Math.round(+data.duration || 0), time = Math.round(+data.time || 0);
            var percent = Math.round(+data.percent || 0);
            if (duration < 0 || duration > 604800 || time < 0 || time > 604800 || percent < 0 || percent > 100) return;
            var item = {hash:String(hash), time:duration ? Math.min(time,duration) : time, duration:duration, percent:percent};
            if (typeof data.card === 'string' && /^[a-z0-9_]{1,64}$/.test(data.card)) {
                item.card = data.card;
                if (/^\d{1,6}$/.test(data.episode) && /^\d{1,6}$/.test(data.season)) {
                    item.season = +data.season; item.episode = +data.episode;
                }
            }
            return item;
        }
        function apply(items) {
            if (!items.length) return;
            applying = true;
            try {
                var bulk = items.length > 6 && T.read && T.filename;
                var all = bulk && L.Storage.get(profile(), {});
                items.forEach(function (raw) {
                    var item = clean(raw.hash, raw);
                    if (!item) return;
                    item.updated = raw.updated;
                    if (bulk) {
                        var hash = item.hash;
                        delete item.hash;
                        all[hash] = item;
                    } else {
                        item.received = true;
                        T.update(item);
                    }
                });
                if (bulk) { L.Storage.set(profile(), all); T.read(); }
            } finally { applying = false; }
        }
        // Never use the player title: for torrents it can be a file name.
        function labelFor(d) {
            if (!ready() || state.titles !== true || !d || !d.timeline || d.iptv) return;
            var card = d.card || {}, tl = d.timeline;
            var title = card.title || card.name || card.original_name || card.original_title || d.first_title;
            if (typeof title !== 'string' || /[<>\\]|:\/\/|www\.|magnet:|^\/|\.(mkv|avi|mp4|mov|ts|m2ts|webm|torrent)\b/i.test(title)) return;
            title = Array.from(title.replace(/\s+/g,' ').trim()).slice(0,128).join('');
            if (!title) return;
            var label = {title:title};
            var season = d.season != null ? d.season : tl.season;
            var episode = d.episode != null ? d.episode : tl.episode;
            if (/^\d{1,6}$/.test(season) && /^\d{1,6}$/.test(episode) && +episode > 0) {
                label.season = +season; label.episode = +episode;
            }
            return label;
        }
        // Match only the current Lampa profile's local History cards. No catalogue lookups.
        var restoring = false, restoreStatus = '';
        function matchHistory(cards, missing, valid) {
            var wanted = Object.create(null), byCard = Object.create(null);
            var hits = Object.create(null), groups = [], jobs = [], pos = 0;
            missing.forEach(function (m) {
                if (m.card) (byCard[m.card] || (byCard[m.card] = [])).push(m);
                else wanted[m.hash] = m;
            });
            function hit(group, m, season, episode) {
                if (!m) return;
                var label = {title:group.title};
                if (episode > 0 && season >= 0) { label.season=season; label.episode=episode; }
                var prev = hits[m.hash];
                // Different cards or episodes can share a playback ID. Skip ambiguous matches.
                if (prev === false) return;
                if (prev && (prev.group !== group || prev.label.episode !== label.episode ||
                    prev.label.season !== label.season)) hits[m.hash] = false;
                else hits[m.hash] = {group:group,label:label};
            }
            var hash = L.Utils && L.Utils.hash;
            var needIds = hash && Object.keys(wanted).length;
            cards.forEach(function (card) {
                if (!card || typeof card !== 'object') return;
                var label = labelFor({card:card,timeline:{}});
                if (!label) return;
                var tv = !!(card.original_name || card.number_of_seasons || card.first_air_date || card.media_type==='tv');
                var source = String(card.source || 'tmdb');
                var id = card.id && ((source==='tmdb'||source==='cub'?'':source+'_')+
                    (tv?'tv_':'movie_')+card.id).toLowerCase().replace(/[^a-z0-9_]/g,'').slice(0,64);
                var group = {title:label.title, rows:[], direct:0};
                groups.push(group);
                if (id && byCard[id]) byCard[id].forEach(function (m) { hit(group,m,m.season,m.episode); });
                if (!needIds) return;
                // The built-in torrent player uses original_title. Timeline can use original_name for TV.
                var originals = [card.original_title,card.original_name].filter(function (name,i,a) {
                    return typeof name==='string' && name.trim() && name.length<=300 && a.indexOf(name)===i;
                });
                originals.forEach(function (name) {
                    if (!tv) return hit(group,wanted[hash(name)]);
                    var seasons = Math.min(80,parseInt(card.number_of_seasons,10)||12);
                    var episodes = Math.min(500,parseInt(card.number_of_episodes,10)||80);
                    for (var s=0; s<=seasons; s++) {
                        jobs.push({group:group,season:s,count:episodes,name:name});
                    }
                });
            });
            // Yield between chunks to keep the TV responsive.
            return new Promise(function (resolve,reject) {
                function run() {
                    try {
                        if (!valid()) return reject('cancel');
                        var end = Date.now()+12, budget=3000;
                        while (pos<jobs.length && budget>0 && Date.now()<end) {
                            var job=jobs[pos++], s=job.season, prefix=String(s)+(s>10?':':'');
                            for (var e=1; e<=job.count; e++) {
                                var m=wanted[hash(prefix+e+job.name)];
                                if (m) hit(job.group,m,s,e);
                            }
                            budget-=job.count;
                        }
                        if (pos<jobs.length) return setTimeout(run,10);
                        missing.forEach(function (m) {
                            var match=hits[m.hash];
                            if (!match) return;
                            if (m.card) match.group.direct++;
                            match.group.rows.push({hash:m.hash,rev:m.rev,label:match.label});
                        });
                        resolve(groups.filter(function (g) { return g.rows.length; }));
                    } catch (err) { reject(err); }
                }
                run();
            });
        }
        function restoreTitles() {
            if (!ready()) return notify('Сначала подключите устройство');
            if (state.titles !== true) return notify('Сначала включите «Передавать названия»');
            if (restoring) return notify('Восстановление уже выполняется');
            var cards;
            try { cards = L.Favorite.get({type:'history'}); } catch (_) {}
            if (!Array.isArray(cards) || !cards.length) return notify('В истории текущего профиля нет доступных карточек');
            var account=state, missing=[], saved=0, writing=false;
            function valid() { return state===account && ready() && account.titles===true; }
            function back() { L.Controller.toggle('settings_component'); }
            function finish(message) {
                restoring=false;
                restoreStatus=valid()?message:'';
                show();
                if (valid()) notify(message);
            }
            function failed(err) {
                if (err===401 && state===account) { account.expired=true; persist(); notify('Доступ отключён. Подключитесь снова.'); }
                finish(err===403 || err===404 ? 'Для восстановления нужен сервер 0.2.3 или новее' :
                    (writing?'Подтверждено записей '+saved+'. ':'')+'Не удалось завершить. Повторите поиск.');
            }
            function readPage(after) {
                if (!valid()) throw Error();
                return request(account,'labels/missing',{after:after}).then(function (page) {
                    if (!valid()) throw Error();
                    missing=missing.concat(page.items);
                    if (page.more && page.after>after) return readPage(page.after);
                    return matchHistory(cards,missing,valid);
                });
            }
            function send(rows,index) {
                if (!valid()) return finish('');
                if (index>=rows.length) return finish('Добавлено названий '+saved+' из '+rows.length+'. Проверьте кабинет.');
                writing=true;
                restoreStatus='Сохранение · '+index+' из '+rows.length; show();
                var batch=rows.slice(index,index+30);
                request(account,'labels/fill',{items:batch}).then(function (reply) {
                    saved+=reply.saved;
                    send(rows,index+batch.length);
                }).catch(failed);
            }
            function preview(groups) {
                if (!valid()) return finish('');
                if (!missing.length) return finish('На сервере нет таймкодов без названий');
                var count=0;
                var choices=groups.map(function (g) {
                    count+=g.rows.length;
                    var title=g.title.replace(/&/g,'&amp;').replace(/\{/g,'&#123;').replace(/\}/g,'&#125;');
                    return {title:title, checkbox:true, checked:true, rows:g.rows,
                        subtitle:'Таймкодов '+g.rows.length+' · '+(g.direct===g.rows.length?'по карточке':
                            g.direct?'по карточке и ID просмотра':'по ID просмотра')};
                });
                restoreStatus='Найдено '+count+' из '+missing.length+' · Карточек в истории '+cards.length;
                restoring=false; show();
                if (!count) return notify(restoreStatus);
                L.Select.show({title:'Найдено '+count+' из '+missing.length,
                    items:[{title:'Сохранить выбранные',save:true,
                        subtitle:'Проверьте список ниже. Нажмите ОК на названии, чтобы снять галочку.'},
                        {title:'Отмена'}].concat(choices),onBack:back,
                    onSelect:function (item) {
                        back();
                        if (!item.save || !valid()) return;
                        var rows=[];
                        choices.forEach(function (choice) { if (choice.checked) rows=rows.concat(choice.rows); });
                        if (!rows.length) return notify('Нет выбранных записей');
                        confirmAction('Отправить названия для '+rows.length+' записей на ваш сервер?',function () {
                            if (!valid() || restoring) return;
                            restoring=true; send(rows,0);
                        });
                    }});
            }
            restoring=true; restoreStatus='Проверяю историю этого профиля…'; show();
            notify(restoreStatus);
            readPage(0).then(preview).catch(failed);
        }
        function toggleTitles() {
            if (!ready()) return notify('Сначала подключитесь в текущем профиле');
            if (state.titles === true) {
                restoreStatus = '';
                state.titles = false;
                playingLabel = null;
                Object.keys(state.queue).forEach(function (k) { delete state.queue[k].label; });
                persist(); show();
                return notify('Передача выключена. Уже сохранённые названия останутся на сервере.');
            }
            var account = state;
            confirmAction('Передавать на ваш сервер название из карточки, сезон и серию при просмотре на этом устройстве?', function () {
                if (state !== account || !ready()) return;
                state.titles = true;
                persist(); show(); notify('Названия будут передаваться со следующего запуска видео');
            });
        }
        function enqueue(item) {
            if (!ready() || !item) return;
            if (state.titles === true && active && String(active.hash) === item.hash && playingLabel) {
                item.label = playingLabel;
            }
            state.queue[item.hash] = item;
            persist();
            clearTimeout(timer);
            timer = setTimeout(sync, 450);
        }
        function sync(manual) {
            if (!ready()) { show(); return; }
            if (busy) { retry = true; return; }
            busy = true;
            var s = state, sent = {}, changes = [], more = false;
            Object.keys(s.queue).slice(0,s.titles === true ? 20 : 100).forEach(function (key) {
                sent[key] = s.queue[key];
                var change = Object.assign({base:s.rev[key] || 0}, sent[key]);
                if (s.titles !== true) delete change.label;
                changes.push(change);
            });
            request(s, 'sync', {since:s.since, changes:changes}).then(function (reply) {
                if (s !== state || !ready()) return;
                var incoming = {}, conflicts = 0;
                reply.ack.forEach(function (row) {
                    var k = row.hash;
                    if (!sent[k]) return;
                    if (s.queue[k] === sent[k]) delete s.queue[k];
                    s.rev[k] = row.rev;
                    if (row.conflict) {
                        conflicts++;
                        if (!s.queue[k]) incoming[k] = row;
                    }
                });
                reply.items.forEach(function (row) {
                    var k = row.hash;
                    s.since = Math.max(s.since, row.rev);
                    if (!clean(k,row) || s.queue[k] || (s.rev[k] || 0) >= row.rev) return;
                    s.rev[k] = row.rev; incoming[k] = row;
                });
                apply(Object.keys(incoming).map(function (k) { return incoming[k]; }));
                more = reply.more || Object.keys(s.queue).length > 0;
                note = more ? 'Синхронизация…' : 'Синхронизировано в ' + new Date().toLocaleTimeString();
                if (changes.length || reply.items.length) persist();
                if (conflicts) notify('Принята более новая версия с сервера');
                else if (manual && !more) notify('Готово · записей ' + Object.keys(s.rev).length);
            }).catch(function (err) {
                if (state !== s) return;
                if (err === 401) { s.expired = true; persist(); }
                note = err === 400 ? 'Сервер отклонил данные' : 'Нет связи · повтор автоматически';
                if (manual) notify(s.expired ? 'Войдите заново' : note);
            }).then(function () {
                busy = false; show();
                if (more || retry) { retry = false; setTimeout(sync, 50); }
            });
        }
        function importLocal() {
            if (!ready()) return notify('Сначала подключите устройство');
            confirmAction('Отправить недостающие таймкоды текущего профиля?', function () {
                if (!ready()) return;
                var local = L.Storage.get(profile(), {}), n = 0;
                Object.keys(local).forEach(function (k) {
                    if (state.rev[k] || state.queue[k]) return;
                    var row = clean(k, typeof local[k] === 'number' ? {percent:local[k]} : local[k]);
                    if (row && (row.percent || row.time)) { state.queue[k] = row; n++; }
                });
                persist(); notify('К отправке ' + n); sync();
            });
        }
        // Non-secret, short-lived URL comparison key. Never send the stream URL to the API.
        function fingerprint(url) {
            try { url = decodeURI(url); } catch (_) {}
            var a = 5381, b = 2166136261;
            for (var i=0; i<url.length; i++) {
                a = ((a*33) ^ url.charCodeAt(i)) >>> 0;
                b = Math.imul(b ^ url.charCodeAt(i), 16777619) >>> 0;
            }
            return ('00000000'+a.toString(16)).slice(-8)+('00000000'+b.toString(16)).slice(-8);
        }
        function offer(d) {
            if (!ready() || !state.iina || !d || !d.timeline || d.iptv || !/^https?:\/\//i.test(d.url)) return;
            if (L.Storage.field(d.torrent_hash ? 'player_torrent' : 'player') !== 'iina') return;
            var item = clean(d.timeline.hash, d.timeline);
            if (!item) return;
            var label = labelFor(d);
            if (label) item.label = label;
            var url = L.Torserver && L.Torserver.toPlayUrl ? L.Torserver.toPlayUrl(d.url) : d.url.replace('&preload','&play');
            request(state, 'offer', {mark:item, fp:fingerprint(url)}).catch(function () { notify('IINA · нет связи с сервером'); });
        }
        function checkpoint() {
            if (!ready() || !active || active.stop_recording || active.waiting_for_user || !active.duration || !active.time) return;
            var item = clean(active.hash, active);
            if (item && active.lastSyncSecond !== item.time) {
                active.lastSyncSecond = item.time;
                enqueue(item);
            }
        }
        T.listener.follow('update', function (e) {
            if (!applying && ready() && e.data) enqueue(clean(e.data.hash, e.data.road));
        });
        L.Player.listener.follow('create', function (e) {
            var tl = e.data && e.data.timeline;
            if (!ready() || !tl || !state.rev[tl.hash] || state.queue[tl.hash]) return;
            var last = T.view(tl.hash, tl);
            tl.time = last.time; tl.duration = last.duration; tl.percent = last.percent;
        });
        L.Player.listener.follow('start', function (d) {
            active = ready() && d ? d.timeline : null;
            playingLabel = labelFor(d);
        });
        L.Player.listener.follow('destroy', function () { active = playingLabel = null; });
        L.Player.listener.follow('external', offer);
        if (L.PlayerVideo && L.PlayerVideo.listener) L.PlayerVideo.listener.follow('pause', checkpoint);
        setInterval(function () { if (ready()) { checkpoint(); sync(); } }, interval);
        document.addEventListener('visibilitychange', function () {
            if (ready()) { if (document.hidden) checkpoint(); sync(); }
        });
        window.addEventListener('online', function () { sync(); });
        window.addEventListener('focus', function () { if (ready()) sync(); });
        var position = false;
        try {
            position = L.Settings.main().render().find('[data-component="player"]').length > 0;
        } catch (_) { /* Other builds append the section at the end. */ }
        A.addComponent({component:uid, after:position ? 'player' : undefined, name:'Мои таймкоды',
            icon:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/></svg>'});
        button('address','Адрес сервера','',configure);
        button('pair','Подключить по коду','',pairDevice);
        button('sync','Синхронизировать сейчас','',function () { if (ready()) sync(true); else notify('Проверьте подключение и профиль'); });
        button('import','Загрузить прежние таймкоды','Загрузить с этого устройства отсутствующие позиции и проценты просмотра, включая досмотренные. Без названий.',importLocal);
        button('titles','Передавать названия','',toggleTitles);
        button('restore','Восстановить названия','',restoreTitles);
        button('iina','Связь с IINA','',function () {
            if (!ready()) return notify('Сначала подключите устройство');
            state.iina = !state.iina; persist(); show();
        });
        button('logout','Выйти','Удаляет ключ и очередь на этом устройстве. Локальный прогресс останется.',logout);
        button('info','Как пользоваться · 0.2.3','Подтвердите коды всех устройств в одном личном кабинете. В плеере Lampa выберите «Продолжить» или «Спрашивать».',function () {
            notify('Откройте тот же фильм или серию. Интервал обмена — 15 секунд.');
        });
        function failed() { loading = false; database = null; show(); }
        try {
            var open = indexedDB.open('lampa_private_timeline_v1', 1);
            open.onupgradeneeded = function () { open.result.createObjectStore('session'); };
            open.onerror = failed;
            open.onsuccess = function () {
                database = open.result;
                var load = database.transaction('session').objectStore('session').get('current');
                load.onerror = failed;
                load.onsuccess = function () {
                    state = load.result || null; loading = false; show();
                    if (ready()) sync();
                };
            };
        } catch (_) { failed(); }
    }
    var tries = 0, started = false;
    function start() {
        if (started) return;
        if (!window.Lampa || !window.Lampa.Listener) {
            if (++tries < 1200) setTimeout(start, 100);
            else window.__lampaSyncV1 = false;
            return;
        }
        if (!window.appready) {
            if (!triesAttached) {
                triesAttached = true;
                window.Lampa.Listener.follow('app', function (e) { if (e.type === 'ready') start(); });
            }
            if (++tries < 1200) setTimeout(start, 100);
            return;
        }
        started = true;
        boot();
    }
    var triesAttached = false;
    start();
})();
