# КТ-07. Осмотры бортовых устройств

Из корня запустить `bash kt07/run.sh > /tmp/plans.jsonl`. Нужен Docker Compose v2. После просмотра остановить `docker compose -f kt07/compose.yaml down`. Следующий up создаст новые анонимные тома. Скрипт требует пустую базу. Шаблон курса в проверенных материалах не найден. Отдельный профиль опыта состоит из mongos, config RS и двух shard RS по одному узлу, без внешних портов и отказоустойчивости. Балансировщик выключен для сравнения. Валидатор inspections из КТ-05, пакетные вставки по мотивам КТ-06. Ranged — контрольная копия тех же данных.

## Как выбрать ключ

Ключ | Различных значений | Рост | Распределение | Фильтр | Риск горячего шарда
---|---:|---|---|---|---
deviceId hashed | 10 000 | хеш немонотонный | по хешу | равенство | один активный прибор
deviceId ranged | 10 000 | ступенчатый в генераторе | граница 5001 | равенство и диапазон | новые номера
observedAt ranged | 100 000 | возрастающий | интервалы времени | период | все новые записи справа
procedureId | 1 | постоянный | неделимая группа | процедура | весь поток

В results.jsonl первые 10 000 вставок дали east/west 5200/4800 и 10000/0 соответственно. На 100 000 итог 50070/49930 и 50000/50000. Равный итог скрывает перекос во время загрузки. Для истории отдельного прибора выбираем hashed.

Фильтр | hashed, шардов / документов просмотрено | ranged, шардов / документов просмотрено
---|---|---
42 | 1 / 10 | 1 / 10
≤100 | 2 / 100000 | 1 / 1000
процедура | 2 / 100000 | 2 / 100000

Показать winningPlan.shards и executionStats в шести explain. Один адресат означает targeted, два — scatter-gather. Локальный индекс может уменьшить чтение без изменения маршрутизации.

## Отчёты

Последняя строка содержит число упоминаний каждого симптома на неисправных шагах (по 10000, unwind и lookup), долю осмотров с неисправностью (facet, 20000 из 100000) и число приборов с повторными неисправными осмотрами по процедуре (10000, две группировки). Справочники предполагаются полными.

rebuild в reports.js выполняет полный merge в новую пустую коллекцию и заменяет symptomTotals через rename. Это убирает исчезнувшие группы. До замены доступна прежняя версия. Политика для эксплуатации — один писатель каждые 5 минут, при возрасте started более 10 минут или пустой витрине читать исходный pipeline. При сбое повторить полную сборку, проверить и убрать оставшуюся build_* вручную. Стенд проверяет две сборки на неподвижных данных, планировщик не запускает.

## Проекция Redis

* Расписание PostgreSQL — String JSON по ключу tm:schedule:<версия>:<начало UTC>:<конец UTC>, TTL 60 с. Промах восстанавливает результат SQL. Выпуск меняет версию. При 2 новых периодах/с и 8 КиБ на ответ в установившемся режиме около 960 КиБ.
* Последняя позиция — GEO tm:geo по vehicle_id и Hash tm:pos с JSON по тому же номеру. Общие ключи без TTL. Логический срок точки 5 минут по generated_at, сравнение revision и запись обеих структур в Lua. Источник восстановления current_position. При 5000 машинах и 300 Б на обе записи около 1,43 МиБ. Рост зависит от размера парка, требуется очистка выбывших машин. Оценки без накладных расходов, реплик и AOF.

## Автоматическая проверка маршрутизации («Восхитительно»)

Кластер развёрнут самостоятельно без шаблона курса (`kt07/compose.yaml`, `kt07/run.sh`). Для автоматической проверки targeted и scatter-gather маршрутизации на поднятом стенде используется [`kt07/verify_routing.sh`](verify_routing.sh) (запускает [`kt07/verify_routing.js`](verify_routing.js) в `router` и проверяет `winningPlan.stage`, `winningPlan.shards`, `nReturned` и `totalDocsExamined` по 10 кейсам).

Сохранённый контрольный прогон — [`kt07/routing_check.json`](routing_check.json) (`status: "PASS"`, `10/10`):

Кейс | Коллекция | Фильтр | Ожидание | Факт (шард / просмотрено / возвращено)
---|---|---|---|---
`hashed_point_42` | `inspections` | `{deviceId: Long(42)}` | targeted (1) | `SINGLE_SHARD` (`west`) / 10 / 10
`hashed_point_other_shard` | `inspections` | `{deviceId: Long(1)}` | targeted (1) | `SINGLE_SHARD` (`east`) / 10 / 10
`hashed_range_lte_100` | `inspections` | `{deviceId: {$lte: Long(100)}}` | scatter-gather (2) | `SHARD_MERGE` (`east`, `west`) / 100000 / 1000
`hashed_in_both_shards` | `inspections` | `{deviceId: {$in: [Long(42), Long(1)]}}` | scatter-gather (2) | `SHARD_MERGE` (`east`, `west`) / 20 / 20
`hashed_non_shard_key_proc` | `inspections` | `{procedureId: proc}` | scatter-gather (2) | `SHARD_MERGE` (`east`, `west`) / 100000 / 100000
`ranged_point_east` | `ranged` | `{deviceId: Long(42)}` | targeted (`east`) | `SINGLE_SHARD` (`east`) / 10 / 10
`ranged_point_west` | `ranged` | `{deviceId: Long(6000)}` | targeted (`west`) | `SINGLE_SHARD` (`west`) / 10 / 10
`ranged_range_east_lte_100` | `ranged` | `{deviceId: {$lte: Long(100)}}` | targeted (`east`) | `SINGLE_SHARD` (`east`) / 1000 / 1000
`ranged_range_west_gte_9901` | `ranged` | `{deviceId: {$gte: Long(9901)}}` | targeted (`west`) | `SINGLE_SHARD` (`west`) / 1000 / 1000
`ranged_non_shard_key_proc` | `ranged` | `{procedureId: proc}` | scatter-gather (2) | `SHARD_MERGE` (`east`, `west`) / 100000 / 100000
