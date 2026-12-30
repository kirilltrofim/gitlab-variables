/** Сообщения серверов по-английски. Серверы отвечают по-русски, переводит страница, а уведомления сама программа:
 * список читает и она, поэтому между скобками должен быть обычный JSON. {} означает любой текст, он переводится так же.
 * Подходит первая строка, поэтому точные стоят выше общих. */
export const MESSAGES = [
  ["{}. Уже задеплоено: {}", "{}. Already deployed: {}"],
  ["Нет прав: для проекта нужна роль Maintainer, для группы Owner. Ответ GitLab: {}", "No permission: you need the Maintainer role in a project or the Owner role in a group. GitLab answered: {}"],
  ["Нет прав: для проекта нужна роль Maintainer, для группы Owner.", "No permission: you need the Maintainer role in a project or the Owner role in a group."],
  ["GitLab не принял токен: возможно, он истёк, отозван или скопирован не полностью.", "GitLab rejected the token. It may have expired, been revoked or been copied incompletely."],
  ["Токену не хватает точечных прав. {}", "The token lacks a fine-grained permission. {}"],
  ["Токену не хватает прав: для изменений нужен токен с правом api.", "The token lacks permission: making changes needs a token with the api scope."],
  ["GitLab просит подождать. Повторите через {} мин.", "GitLab asks to wait. Try again in {} min."],
  ["GitLab перегружен или не отвечает. Повторите через несколько минут.", "GitLab is overloaded or does not respond. Try again in a few minutes."],
  ["Ответ GitLab оборвался ({}).", "The response from GitLab was cut off ({})."],
  ["Сертификат GitLab не прошёл проверку ({}).", "The GitLab certificate failed verification ({})."],
  ["GitLab не отвечает по адресу {} ({}).", "GitLab does not respond at {} ({})."],
  ["GitLab перенаправляет на другой адрес ({}). Укажите в GITLAB_URL точный адрес.", "GitLab redirects to another address ({}). Set the exact address in GITLAB_URL."],
  ["По адресу {} отвечает не GitLab API.", "The address {} does not answer as the GitLab API."],
  ["GitLab не сохранил окружение: у групп оно доступно только в Premium и Ultimate.", "GitLab did not save the environment: for groups it is available only in Premium and Ultimate."],
  ["Место занято другой переменной. Сначала примените правку, которая его освобождает.", "Another variable already has this place. First apply the change that frees it."],
  ["Пока вы правили, переменную удалили в GitLab.", "The variable was deleted in GitLab while you were editing."],
  ["Пока вы правили, переменную изменили в GitLab. Сейчас показано новое исходное значение, проверьте и примените ещё раз.", "The variable was changed in GitLab while you were editing. The new original value is shown now: review it and apply again."],
  ["GitLab сохранил {} для всех окружений вместо {}, и убрать её не получилось. Удалите её в GitLab вручную.", "GitLab saved {} for all environments instead of {}, and it could not be removed. Delete it in GitLab yourself."],
  ["Чтобы скрыть переменную группы с отдельным окружением, сначала удалите её и примените, затем создайте скрытую. Значение сохраните заранее.", "To hide a group variable that has its own environment, delete it and apply first, then create a hidden one. Save the value beforehand."],
  ["Нет прав на изменение этого места.", "You have no permission to change this place."],
  ["Скрытую переменную нельзя переименовать.", "A hidden variable cannot be renamed."],
  ["Такая переменная с этим окружением уже появилась в GitLab.", "A variable with this key and environment already exists in GitLab."],
  ["Переменные меняются местами. Сделайте перенос в два шага.", "The variables swap places. Do the move in two steps."],
  ["Не изменено: прежнее значение не удалось сохранить на новом месте.", "Not changed: the previous value could not be saved in the new place."],
  ["Не удалено: другая правка не прошла, поэтому прежние значения оставлены.", "Not deleted: another change failed, so the previous values were kept."],
  ["Не удалено: общая переменная в группах сейчас не такая, какой была при подготовке. Если она верна, нажмите «Вернуть» и удалите копию отдельно.", "Not deleted: the shared variable in the groups is no longer the same as when you prepared this change. If it is correct, press “Undo” and delete the copy separately."],
  ["Не удалено: в проекте остаётся другая копия этой переменной, и она перекрыла бы общую.", "Not deleted: another copy of this variable stays in the project and would override the shared one."],
  ["Не удалено: новые значения ещё не записаны.", "Not deleted: the new values are not saved yet."],
  ["Значения меняются местами. Сделайте это в два шага, чтобы ни одно не потерялось.", "The values swap places. Do it in two steps so that neither is lost."],
  ["Правка не выполнена.", "The change was not made."],
  ["Ветки больше нет.", "The branch no longer exists."],
  ["Ветка уже не та, что на экране. Обновите список.", "The branch is not the one on the screen any more. Refresh the list."],
  ["В ветке появился более новый пайплайн. Обновите список.", "The branch has a newer pipeline. Refresh the list."],
  ["В ветке появился новый коммит. Откройте окно сборки ещё раз.", "The branch has a new commit. Open the build window again."],
  ["GitLab не разрешил создать пайплайн. Проверьте права токена и право запускать пайплайны на этой ветке, если она защищена.", "GitLab did not allow creating a pipeline. Check the token permissions and, if the branch is protected, the right to run pipelines on it."],
  ["Собирается более новый коммит, автодеплой отключён", "A newer commit is being built, auto-deploy is off"],
  ["Сервис не найден. Обновите список.", "The service was not found. Refresh the list."],
  ["Был долгий перерыв, автодеплой отменён", "There was a long break, auto-deploy canceled"],
  ["Пайплайн или ветка пропали из GitLab", "The pipeline or the branch is gone from GitLab"],
  ["В ветке появился более новый пайплайн, автодеплой отменён", "The branch has a newer pipeline, auto-deploy canceled"],
  ["В ветке появился более новый пайплайн", "The branch has a newer pipeline"],
  ["В новом пайплайне нет задачи {}", "The new pipeline has no job {}"],
  ["Запуск {} не подтвердился, проверьте его в GitLab", "The start of {} was not confirmed, check it in GitLab"],
  ["Автодеплой отменён: ждёт ручного запуска {}", "Auto-deploy canceled: {} is waiting for a manual start"],
  ["Автодеплой отменён. {}", "Auto-deploy canceled. {}"],
  ["Автодеплой отменён", "Auto-deploy canceled"],
  ["Сборка готова. {}", "Build finished. {}"],
  ["Сборка готова", "Build finished"],
  ["Сборка упала", "Build failed"],
  ["Сборка отменена", "Build canceled"],
  ["Не удалось узнать состояние. {}", "Could not check the status. {}"],
  ["Имя сертификата: от 1 до 64 символов.", "Certificate name: 1 to 64 characters."],
  ["«{}» не похоже на DNS-имя или IP-адрес.", "“{}” does not look like a DNS name or an IP address."],
  ["Срок: от 1 до 3650 дней.", "Validity: 1 to 3650 days."],
  ["Неизвестный тип ключа.", "Unknown key type."],
  ["Не удалось создать сертификат: {}", "Could not create the certificate: {}"],
  ["DEPLOY_JOBS в файле .env: неверное регулярное выражение.", "DEPLOY_JOBS in the .env file: invalid regular expression."],
  ["Уже выполняется", "Already running"],
  ["Уже выполняется.", "Already running."],
  ["Предыдущие этапы не пройдены.", "Previous stages have not passed."],
  ["Ещё не пройдено: {}", "Not finished yet: {}"],
  ["Не пройдено: {}", "Not passed: {}"],
  ["Предыдущие этапы не пройдены", "Previous stages have not passed"],
  ["Пайплайны недоступны", "Pipelines are not available"],
  ["GitLab не разрешил запуск. Возможно, у вас нет прав на эту ветку или окружение, или в проекте запрещён повтор устаревшего деплоя. Ответ GitLab: {}", "GitLab did not allow the start. You may lack permission for this branch or environment, or the project may forbid repeating an outdated deploy. GitLab answered: {}"],
  ["GitLab не разрешил запуск. Возможно, у вас нет прав на эту ветку или окружение, или в проекте запрещён повтор устаревшего деплоя.", "GitLab did not allow the start. You may lack permission for this branch or environment, or the project may forbid repeating an outdated deploy."],
  ["Задача уже не та, что на экране. Обновите список.", "The job is not the one on the screen any more. Refresh the list."],
  ["Задачу уже запустил кто-то другой, или её состояние изменилось.", "Someone else has already started the job, or its status has changed."],
  ["{} задан переменной окружения. Уберите её и перезапустите программу.", "{} is set by an environment variable. Remove it and restart the app."],
  ["Не удалось записать файл .env ({}).", "Could not write the .env file ({})."],
  ["Не удалось прочитать файл .env ({}).", "Could not read the .env file ({})."],
  ["Адрес GitLab должен начинаться с https:// или http://", "The GitLab address must start with https:// or http://"],
  ["GITLAB_URL в файле .env должен начинаться с https:// или http://", "GITLAB_URL in the .env file must start with https:// or http://"],
  ["Введите токен.", "Enter a token."],
  ["В токене есть лишние символы. Скопируйте его ещё раз.", "The token contains extra characters. Copy it again."],
  ["Неверный запрос.", "Invalid request."],
  ["Неверный JSON в запросе.", "Invalid JSON in the request."],
  ["Запрос оборвался.", "The request was cut off."],
  ["Слишком большой запрос.", "The request is too large."],
  ["Неверный адрес.", "Wrong address."],
  ["Откройте программу, а не её адрес.", "Open the app, not its address."],
  ["Откройте ссылку из терминала, где запущена программа. После каждого запуска она новая.", "Open the link from the terminal where the app runs. It is new after every start."],
  ["Не найдено.", "Not found."],
  ["Запрос с другой страницы.", "The request came from another page."],
  ["Чтение прервано.", "Reading was interrupted."],
  ["Система не дала случайных чисел.", "The system did not provide random numbers."],
  ["Сервер занят загрузкой или применением. Повторите через несколько секунд.", "The server is busy loading or applying. Try again in a few seconds."],
  ["Сервер занят. Повторите через несколько секунд.", "The server is busy. Try again in a few seconds."],
  ["Сейчас применяются переменные. Повторите через несколько секунд.", "Variables are being applied right now. Try again in a few seconds."],
  ["Деплой уже запущен, остановить его можно в GitLab", "The deploy has already started, you can stop it in GitLab"],
  ["Подключение к GitLab сменилось во время поиска.", "The GitLab connection changed during the search."],
  ["Данные изменились во время чтения. Обновите список.", "The data changed while it was being read. Refresh the list."],
  ["Внутренняя ошибка сервера.", "Internal server error."],
  ["Код недоступен", "Code is not available"],
  ["Не удалось удалить токен из хранилища паролей ({}).", "Could not delete the token from the password store ({})."],
  ["Токен не удалось сохранить в хранилище паролей. При следующем запуске его придётся ввести снова. Прежний токен мог остаться в хранилище.", "The token could not be saved in the password store. You will have to enter it again next time. The previous token may still be in the store."],
  ["Токен не удалось сохранить в хранилище паролей. При следующем запуске его придётся ввести снова.", "The token could not be saved in the password store. You will have to enter it again next time."],
  ["Хранилище паролей не отвечает. Если токен сохраняли раньше, он мог там остаться: проверьте запись gitlab-token.", "The password store does not respond. If a token was saved before, it may still be there: check the gitlab-token entry."],
  ["Деплой прошёл", "Deploy finished"],
  ["Деплой упал", "Deploy failed"],
  ["Деплой отменён", "Deploy canceled"],
  ["Деплой пропущен", "Deploy skipped"],
  ["Итог деплоя неизвестен", "Deploy result unknown"],
  ["Сборка или деплой остановились", "Build or deploy stopped"],
  ["Деплой и сборки закончились", "Deploys and builds finished"],
  ["Есть неудачные деплои или сборки", "Some deploys or builds failed"],
  ["Задача так и не запустилась", "The job never started"],
  ["GitLab не показывает эту задачу", "GitLab does not show this job"],
  ["GitLab не отвечает", "GitLab does not respond"],
  ["Успешно: {}, неудачно: {}. {}", "Succeeded: {}, failed: {}. {}"],
  ["Успешно: {}.", "Succeeded: {}."],
  ["Программа ещё применяет изменения или ждёт сборку, чтобы запустить деплой. Если закрыть её сейчас, работа прервётся.", "The app is still applying changes or waiting for a build to start a deploy. If you close it now, this work will stop."],
  ["Программа не отвечает. Если закрыть её сейчас, неприменённые изменения и начатая работа пропадут.", "The app does not respond. If you close it now, unapplied changes and unfinished work will be lost."],
  ["Есть неприменённые изменения. Если закрыть программу, они пропадут.", "There are unapplied changes. If you close the app, they will be lost."],
  ["Закрыть программу?", "Close the app?"],
  ["Не закрывать", "Keep open"],
  ["Закрыть", "Close"],
  ["Завершить", "Quit"],
  ["Правка", "Edit"],
  ["{} Неизвестно, создалась ли переменная: проверьте её в GitLab.", "{} It is unknown whether the variable was created: check it in GitLab."],
  ["{} Прежнюю переменную вернуть не удалось. Её значение осталось в черновике: не закрывайте страницу и примените ещё раз.", "{} The previous variable could not be restored. Its value is still in the draft: do not close the page, and apply it again."],
  ["{} Сборка могла запуститься: проверьте в GitLab, прежде чем повторять.", "{} The build may have started: check GitLab before you try again."],
  ["{} Проверьте, что .gitlab-ci.yml разрешает запуск не только при push.", "{} Check that .gitlab-ci.yml allows runs other than on push."],
  ["{} Задача могла запуститься: проверьте её в GitLab, прежде чем повторять.", "{} The job may have started: check it in GitLab before you try again."],
  ["{}. {}, проверьте деплой там.", "{}. {}, check the deploy there."],
  ["Задеплоено: {}. {}", "Deployed: {}. {}"],
  ["Задеплоено: {}", "Deployed: {}"],
  ["{} так и не запустилась", "{} never started"],
  ["{}: деплой упал", "{}: deploy failed"],
  ["{}: деплой отменён", "{}: deploy canceled"],
  ["GitLab ответил {}", "GitLab answered {}"],
  ["{}: GitLab не разрешил запуск. Возможно, у вас нет прав на эту ветку или окружение, или в проекте запрещён повтор устаревшего деплоя. Ответ GitLab: {}", "{}: GitLab did not allow the start. You may lack permission for this branch or environment, or the project may forbid repeating an outdated deploy. GitLab answered: {}"],
  ["{}: GitLab не разрешил запуск. Возможно, у вас нет прав на эту ветку или окружение, или в проекте запрещён повтор устаревшего деплоя.", "{}: GitLab did not allow the start. You may lack permission for this branch or environment, or the project may forbid repeating an outdated deploy."],
  ["{}. {}", "{}. {}"],
  ["{}: {}", "{}: {}"]
];

const parts = MESSAGES.map(([ru, en]) => [ru.split("{}"), en.split("{}")]);

/** Куски текста на месте {} или undefined, если шаблон не подошёл */
function holes(text, ru) {
  if (ru.length === 1) return text === ru[0] ? [] : undefined;
  const last = ru[ru.length - 1];
  if (!text.startsWith(ru[0]) || !text.endsWith(last) || text.length < ru[0].length + last.length) return;
  let rest = text.slice(ru[0].length, text.length - last.length);
  const found = [];
  for (const x of ru.slice(1, -1)) {
    const at = rest.indexOf(x);
    if (at < 0) return;
    found.push(rest.slice(0, at));
    rest = rest.slice(at + x.length);
  }
  return [...found, rest];
}
export function english(text) {
  if (!/[а-яё]/i.test(text)) return text;
  for (const [ru, en] of parts) {
    const found = holes(text, ru);
    if (found) return en.map((x, i) => x + (i < found.length ? english(found[i]) : "")).join("");
  }
  return text;
}
/** Переводит сообщения в ответе сервера. Значения переменных и комментарии в истории написал человек, их не трогаем. */
export function translated(answer) {
  if (Array.isArray(answer)) answer.forEach(translated);
  else if (answer && typeof answer === "object")
    for (const k in answer)
      if (typeof answer[k] !== "string") k === "log" || translated(answer[k]);
      else if (k === "error" || k === "note" || k === "why") answer[k] = english(answer[k]);
  return answer;
}
