# F2 (T209/T211, R-B4): dono por fila e por tópico. Quem não está no mapa não passa em
# scripts/guard-run-in-tf.sh. O dono é o serviço que PUBLICA/AGENDA (evidência: código de worker-functions).
#   whatsapp-paced           VacancyAutoInviteHandler.ts:16 (agenda)
#   admission-reminders      RealAdmissionReminderTasks.ts:9 (agenda)
#   interview-reminders      CloudTasksClient (src/shared/events); SEM chamador de produção medido — só teste
#   outbox-enqueued          StageMessageHandler.ts:213, InvitePresentationMeetingUseCase.ts:158 (publicam)
#   talentum-prescreening-qualified  ProcessTalentumPrescreening.ts:726 (publica)
#   regua-steps             spec 123 (régua): worker-functions agenda a task regua-<stepId> (cloud_tasks.tf)
#   prescreening-events(-dlq)  prescreening_service.tf (serviço publica; o DLQ recebe do push, dono = o mesmo serviço)
locals {
  messaging_ownership = {
    "queue/whatsapp-paced"                  = "worker-functions"
    "queue/admission-reminders"             = "worker-functions"
    "queue/interview-reminders"             = "worker-functions"
    "queue/regua-steps"                     = "worker-functions"
    "queue/worker-relink-checks"            = "worker-functions"
    "topic/outbox-enqueued"                 = "worker-functions"
    "topic/talentum-prescreening-qualified" = "worker-functions"
    "topic/prescreening-events"             = "prescreening-service"
    "topic/prescreening-events-dlq"         = "prescreening-service"
  }
}
