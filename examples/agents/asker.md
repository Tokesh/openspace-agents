---
name: Asker
role: Пример скрипта с вопросами
color: #3bb3b0
type: script
command: bash -c 'for f in alpha beta; do echo "Нашёл задачу: $f"; printf "Обработать? [y/N] "; read a; if [ "$a" = y ]; then echo "$f: готово"; else echo "$f: пропущено"; fi; done'
cwd: ~
interactive: true
---

Показывает, как офис работает со скриптами, которые задают вопросы:
когда скрипт ждёт ответа, над сотрудником появляется «?», а в офисе открывается окно с кнопками.
Замени command на свой скрипт и оставь interactive: true.
