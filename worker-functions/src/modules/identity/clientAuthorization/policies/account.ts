/**
 * Política da PRÓPRIA conta: a `Account` é montada do token (uid e dono), então `resource.uid == context.tokenUid`
 * só fecha quando o recurso é o login que chamou (D650: sem comparar header).
 * `VerifyOwnPhone` (OTP do celular, start/confirm) vale para qualquer pessoa SEM exigir `care:worker` nem ficha: quem reclama uma
 * ficha importada ainda não tem ficha. Quem decide de qual ficha é o código é o caso de uso (identidade só do token, código ao
 * número gravado na ficha), não esta política.
 */
export const ACCOUNT_POLICIES = `
permit(principal is Person, action in [Action::"DeleteOwnAccount", Action::"VerifyOwnPhone"], resource is Account)
  when { resource.owner == principal && resource.uid == context.tokenUid };
`;
