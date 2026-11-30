import { formaterMontant } from './format';
import { retardCommande } from './retards';

// Repli quand le pays n'a pas d'indicatif renseigné (écran Pays).
const INDICATIFS_PAR_CODE = {
  CI: '225', TG: '228', BJ: '229', SN: '221', BF: '226', ML: '223', NE: '227', GN: '224',
  CM: '237', GA: '241', CG: '242', CD: '243', FR: '33', BE: '32',
};

// Pays où le 0 initial du numéro local fait partie du numéro international
// (Côte d'Ivoire et Bénin depuis leur passage à 10 chiffres) ; ailleurs ce 0
// est un simple préfixe national qu'il faut retirer.
const GARDENT_LE_ZERO = ['225', '229'];

export function indicatifDuPays(pays) {
  if (!pays) return '';
  return String(pays.indicatif || INDICATIFS_PAR_CODE[pays.code] || '').replace(/\D/g, '');
}

/**
 * Numéro au format attendu par wa.me (chiffres uniquement, indicatif inclus).
 * Un champ client peut contenir plusieurs numéros séparés par "/" : on prend le
 * premier. Retourne '' si le numéro est inexploitable.
 */
export function numeroInternational(telephone, indicatif) {
  const premier = String(telephone || '').split(/[/,;]/)[0].trim();
  if (!premier) return '';
  if (premier.startsWith('+')) return premier.replace(/\D/g, '');

  const chiffres = premier.replace(/\D/g, '');
  if (chiffres.startsWith('00')) return chiffres.slice(2);
  if (!indicatif) return '';
  // Déjà saisi avec l'indicatif, sans le "+".
  if (chiffres.startsWith(indicatif) && chiffres.length >= indicatif.length + 8) return chiffres;
  const national = !GARDENT_LE_ZERO.includes(indicatif) && chiffres.startsWith('0') ? chiffres.slice(1) : chiffres;
  return indicatif + national;
}

// Retour du 04/11/2026 : plus aucun emoji (ils s'affichaient en « � » chez
// beaucoup de clients). Mise en forme uniquement en ASCII : une phrase par
// ligne, une ligne vide entre les blocs, mots clés en *gras* (syntaxe WhatsApp).
const assembler = (...blocs) => blocs.filter(Boolean).join('\n\n');

/**
 * Message adapté à l'étape où en est la commande, avec le lien de suivi.
 * `commande` vient de l'API (client_id peuplé) ; `options.devise` est le
 * symbole de la devise (ex. "F CFA") et `options.jourLivraison` le jour prévu
 * au calendrier, s'il existe.
 *
 * Ton repris des messages que l'équipe envoyait déjà à la main (retour du
 * 09/10/2026) : vouvoiement chaleureux, court, avec le lien de suivi et le
 * numéro de commande en dernière ligne.
 */
export function messageCommande(commande, { lien, devise = '', jourLivraison = '', fraisLivraison = 0, maintenant = new Date() } = {}) {
  const client = commande.client_id || {};
  const prenom = client.nom ? String(client.nom).trim().split(/\s+/)[0] : '';
  const salut = prenom ? `Bonjour ${prenom},` : 'Bonjour,';
  const numero = commande.numero;
  const reste = Number(commande.reste_a_payer) || 0;
  // Le surplus déjà versé par le client compte comme frais de livraison réglés.
  const surplus = Number(commande.surplus_regle) || 0;
  const frais = Math.max(0, (Number(fraisLivraison) || 0) - surplus);
  const m = (v) => `*${formaterMontant(v, devise)}*`;

  // Les frais de livraison ne sont pas inclus dans le solde de la commande : on
  // annonce le total à prévoir le jour de la livraison.
  let paiement = '';
  if (reste > 0 && frais > 0) {
    paiement = `À prévoir à la livraison :\nSolde ${m(reste)} + frais de livraison ${m(frais)}\nSoit ${m(reste + frais)} au total.`;
  } else if (reste > 0) {
    paiement = `Solde à régler à la livraison : ${m(reste)}`;
  } else if (frais > 0) {
    paiement = `Votre commande est déjà réglée.\nIl ne reste que les frais de livraison : ${m(frais)}`;
  } else if (surplus > 0) {
    paiement = 'Tout est déjà réglé, rien à payer à la livraison.';
  }

  const suivi = `Suivez votre commande ici :\n${lien}\n(votre numéro de téléphone vous sera demandé)`;
  const pied = `Commande ${numero}`;

  if (commande.statut_commande === 'Annulee') {
    return assembler(salut, "Votre commande a été *annulée*.\nPour toute question, n'hésitez pas à nous écrire.", pied);
  }

  // Colis en retard (retour du 30/11/2026) : message d'excuse qui explique et rassure, à la
  // place du message d'étape. Les échecs de livraison et les erreurs de fabrication gardent leur propre texte.
  if (messageEstUneExcuse(commande, maintenant)) return messageExcuseRetard(commande, { salut, pied, suivi });

  switch (commande.statut_livraison) {
    case 'Livree':
      return assembler(
        salut,
        "Votre bijou vous a bien été *livré*.\nMerci pour votre confiance, nous espérons qu'il vous plaît.",
        pied,
      );
    case 'Retour_echec':
      return assembler(
        salut,
        "Nous n'avons malheureusement pas pu vous livrer votre bijou.\nQuand serez-vous disponible pour une nouvelle livraison ?\nRépondez-nous ici, nous reprogrammons tout de suite.",
        suivi,
        pied,
      );
    case 'En_livraison':
      return assembler(
        salut,
        `Votre bijou est *en cours de livraison*${jourLivraison ? ` (prévue le ${jourLivraison})` : ''}.\nMerci de rester joignable.`,
        paiement,
        suivi,
        pied,
      );
    case 'Recue_en_pays':
      return assembler(
        salut,
        "Bonne nouvelle, votre bijou vient d'*arriver chez nous*.\nNous programmons votre livraison et vous contactons très vite.",
        paiement,
        suivi,
        pied,
      );
    default:
      break;
  }
  if (commande.statut_fabrication === 'Terminee') {
    return assembler(
      salut,
      // Retour du 07/11/2026 : l'ancien texte était lu comme « votre bijou est prêt à
      // être livré » (une dizaine de clients ont écrit pour la livraison). On dit
      // explicitement que la livraison n'est PAS encore possible et qu'on les recontacte.
      'La fabrication de votre bijou personnalisé est *terminée*.\nIl n\'est pas encore prêt à être livré : il doit d\'abord voyager jusqu\'à chez nous, ce qui prend environ *7 jours*.',
      'Nous vous contactons dès son arrivée pour programmer la livraison.\nVous n\'avez rien à faire pour le moment.',
      suivi,
      `Merci pour votre confiance.\n${pied}`,
    );
  }
  if (commande.statut_fabrication === 'En_fabrication') {
    return assembler(
      salut,
      "Votre bijou personnalisé est *en cours de fabrication*.\nNous vous prévenons dès qu'il est prêt.",
      suivi,
      `Merci pour votre confiance.\n${pied}`,
    );
  }
  return assembler(
    salut,
    'Merci pour votre commande.\nElle est bien *confirmée* et part bientôt en fabrication.',
    suivi,
    `Merci pour votre confiance.\n${pied}`,
  );
}

/**
 * Message d'excuse quand la commande est en retard : reconnaît que le délai n'est pas
 * normal, explique brièvement sans accuser personne, annonce une vérification et un retour.
 * Pas d'emoji (retour du 04/11/2026).
 */
function messageExcuseRetard(commande, { salut, pied, suivi }) {
  const excuse = "Nous sommes sincèrement désolés pour cette attente.\nEffectivement, ce délai n'est pas normal et nous comprenons votre inquiétude.";
  let explication;
  if (commande.statut_livraison === 'Recue_en_pays') {
    // Le colis est chez nous : le retard est de notre côté.
    explication = "Votre bijou est bien arrivé chez nous, mais sa livraison n'a pas encore été programmée, et nous nous en excusons.\nNous vous contactons très vite pour convenir du jour de livraison.";
  } else if (commande.statut_fabrication === 'En_fabrication') {
    explication = "Nous rencontrons actuellement un retard dans la fabrication de certaines commandes.\nNous vérifions la situation de votre commande et revenons vers vous avec une mise à jour.";
  } else {
    explication = "Nous rencontrons actuellement des perturbations logistiques qui ont retardé l'arrivée de certains colis.\nNous vérifions la situation de votre commande et revenons vers vous avec une mise à jour.";
  }
  return assembler(salut, excuse, explication, suivi, `Merci pour votre patience et votre compréhension.\n${pied}`);
}

/**
 * Vrai si le message WhatsApp de cette commande est le message d'excuse (sert aussi à l'indiquer sur le bouton).
 * Retard visible du client : fabrication ou transit dépassés, ou colis reçu en pays mais livraison pas
 * programmée depuis 2 jours. Pas pour « pas encore envoyée à l'usine » (le client n'est pas encore en retard),
 * ni pour un échec de livraison ou une erreur de fabrication (textes dédiés).
 */
export function messageEstUneExcuse(commande, maintenant = new Date()) {
  if (commande.statut_commande === 'Annulee' || commande.statut_livraison === 'Retour_echec' || commande.statut_fabrication === 'Erreur') return false;
  const retard = retardCommande(commande, maintenant);
  if (!retard) return false;
  return retard.niveau === 'retard' || commande.statut_livraison === 'Recue_en_pays';
}

export function lienSuivi(numero) {
  return `${window.location.origin}/suivi?numero=${encodeURIComponent(numero)}`;
}

/** Lien wa.me prêt à ouvrir (null si le numéro du client est inexploitable). */
export function lienWhatsApp(commande, pays, options = {}) {
  const client = commande.client_id || {};
  const numero = numeroInternational(client.telephone_whatsapp, indicatifDuPays(pays));
  if (!numero) return null;
  const devise = options.devise || (pays && pays.devise_locale_id ? pays.devise_locale_id.symbole || pays.devise_locale_id.code : '');
  const fraisLivraison = pays && pays.frais_livraison ? pays.frais_livraison : 0;
  const texte = messageCommande(commande, { lien: lienSuivi(commande.numero), devise, jourLivraison: options.jourLivraison, fraisLivraison });
  return `https://wa.me/${numero}?text=${encodeURIComponent(texte)}`;
}

/**
 * Messages de relance (retour du 23/10/2026), même ton que les messages de
 * suivi. `item` vient de /relances : { nom, numero, montant }. Aucune offre ni
 * promotion n'est inventée : la relance de fidélisation reste une prise de
 * nouvelles.
 */
export function messageRelance(type, { nom, numero, montant = 0 }, { devise = '' } = {}) {
  const prenom = nom ? String(nom).trim().split(/\s+/)[0] : '';
  const salut = prenom ? `Bonjour ${prenom},` : 'Bonjour,';
  const pied = numero ? `Commande ${numero}` : '';
  if (type === 'reste_a_payer') {
    return assembler(
      salut,
      `Nous espérons que votre bijou vous plaît.\nIl reste un solde de *${formaterMontant(montant, devise)}* à régler sur votre commande.\nPourriez-vous nous le régler dès que possible ?\nMerci beaucoup.`,
      pied,
    );
  }
  if (type === 'avis') {
    return assembler(
      salut,
      "Votre bijou est arrivé il y a quelques jours : nous espérons qu'il vous plaît.\nVotre avis compte beaucoup pour nous !\nAuriez-vous un petit mot, ou une photo de vous avec votre bijou, à nous partager ?",
      `Merci pour votre confiance.\n${pied}`.trim(),
    );
  }
  return assembler(
    salut,
    'Nous espérons que votre bijou vous plaît toujours.\nNous avons de nouvelles créations à vous faire découvrir :\nsouhaitez-vous que nous vous les présentions ?',
    'À très vite,\nSANAA',
  );
}

/** Lien wa.me d'une relance (null si le numéro du client est inexploitable). */
export function lienWhatsAppRelance(type, item, pays) {
  const numero = numeroInternational(item.telephone, indicatifDuPays(pays));
  if (!numero) return null;
  const devise = pays && pays.devise_locale_id ? pays.devise_locale_id.symbole || pays.devise_locale_id.code : '';
  const texte = messageRelance(type, item, { devise });
  return `https://wa.me/${numero}?text=${encodeURIComponent(texte)}`;
}
