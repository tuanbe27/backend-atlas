# Quay GIF demo lab 1: vhs docs/media/lab1.tape (cần lab đang chạy ở :3001)
Output docs/media/lab1.gif
Set Shell bash
Set FontSize 16
Set Width 1200
Set Height 720
Set Padding 16
Set Theme "Dracula"
Set TypingSpeed 15ms

Hide
Type `export PS1='$ ' A=http://localhost:3001 H='Content-Type: application/json'; post(){ curl -s -X POST -H "$H" "$@"; echo; }; clear`
Enter
Show

Type "RUN=$(curl -s -X POST $A/runs | jq -r .runId); echo $RUN"
Enter
Sleep 1.5s
Type `post $A/runs/$RUN/orders -d '{"orderId":"ok"}'`
Enter
Sleep 1.5s
Type `post $A/runs/$RUN/orders -d '{"orderId":"t","failMode":"transient:2"}'`
Enter
Sleep 1.5s
Type `post $A/runs/$RUN/orders -d '{"orderId":"p","failMode":"permanent"}'`
Enter
Sleep 5s
Type "curl -s $A/runs/$RUN/dlq | jq -c"
Enter
Sleep 2s
Type `post $A/runs/$RUN/dlq/redrive -d '{"orderId":"p","failMode":"none"}'`
Enter
Sleep 3s
Type "curl -s $A/runs/$RUN | jq -c"
Enter
Sleep 4s
