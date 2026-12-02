/**
 * The database as TypeScript sees it.
 *
 * Kept in the generated shape so it can be replaced wholesale once the schema
 * grows past hand-editing:
 *
 *     npm run db:types
 *
 * Every client is parameterised with this type, which is what makes
 * `supabase.from("profiles").select()` return rows instead of `any` and what
 * catches a column rename at the type level rather than at runtime.
 */

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

/** Where an ATH Móvil Payment Button payment stands; see lib/ath-movil/button. */
/** Where a PayPal order stands; see 20261224120100_paypal_payments.sql. */
export type PayPalOrderStatus =
  | "created"
  | "capturing"
  | "pending"
  | "completed"
  | "voided"
  | "failed";

export type AthMovilButtonStatus =
  | "open"
  | "confirm"
  | "authorizing"
  | "completed"
  | "cancelled"
  | "expired"
  | "failed";

export type Database = {
  public: {
    Tables: {
      profiles: {
        Row: {
          id: string;
          handle: string;
          full_name: string;
          account_type: Database["public"]["Enums"]["account_type"];
          avatar_url: string | null;
          avatar_path: string | null;
          bio: string | null;
          city: string | null;
          club: string | null;
          is_public: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          handle: string;
          full_name: string;
          account_type?: Database["public"]["Enums"]["account_type"];
          avatar_url?: string | null;
          avatar_path?: string | null;
          bio?: string | null;
          city?: string | null;
          club?: string | null;
          is_public?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          handle?: string;
          full_name?: string;
          account_type?: Database["public"]["Enums"]["account_type"];
          avatar_url?: string | null;
          avatar_path?: string | null;
          bio?: string | null;
          city?: string | null;
          club?: string | null;
          is_public?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      profile_private: {
        Row: {
          id: string;
          birth_date: string | null;
          gender: Database["public"]["Enums"]["profile_gender"] | null;
          shirt_size: Database["public"]["Enums"]["shirt_size"] | null;
          phone: string | null;
          emergency_contact_name: string | null;
          emergency_contact_phone: string | null;
          address_line1: string | null;
          address_line2: string | null;
          address_city: string | null;
          address_state: string | null;
          address_postal_code: string | null;
          locale: string;
          email_reminders: boolean;
          email_results: boolean;
          email_updates: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          birth_date?: string | null;
          gender?: Database["public"]["Enums"]["profile_gender"] | null;
          shirt_size?: Database["public"]["Enums"]["shirt_size"] | null;
          phone?: string | null;
          emergency_contact_name?: string | null;
          emergency_contact_phone?: string | null;
          address_line1?: string | null;
          address_line2?: string | null;
          address_city?: string | null;
          address_state?: string | null;
          address_postal_code?: string | null;
          locale?: string;
          email_reminders?: boolean;
          email_results?: boolean;
          email_updates?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          birth_date?: string | null;
          gender?: Database["public"]["Enums"]["profile_gender"] | null;
          shirt_size?: Database["public"]["Enums"]["shirt_size"] | null;
          phone?: string | null;
          emergency_contact_name?: string | null;
          emergency_contact_phone?: string | null;
          address_line1?: string | null;
          address_line2?: string | null;
          address_city?: string | null;
          address_state?: string | null;
          address_postal_code?: string | null;
          locale?: string;
          email_reminders?: boolean;
          email_results?: boolean;
          email_updates?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "profile_private_id_fkey";
            columns: ["id"];
            isOneToOne: true;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      events: {
        Row: {
          id: string;
          organizer_id: string;
          slug: string;
          status: Database["public"]["Enums"]["event_status"];
          published_at: string | null;
          name: string;
          description: string;
          type: Database["public"]["Enums"]["event_type"] | null;
          event_date: string | null;
          end_date: string | null;
          last_day: string | null;
          start_time: string | null;
          registration_opens: string | null;
          registration_closes: string | null;
          anywhere: boolean;
          venue: string | null;
          address: string;
          city: string | null;
          region: string;
          postal_code: string | null;
          country: string;
          difficulty: Database["public"]["Enums"]["event_difficulty"];
          terrain: string;
          elevation_gain: number;
          cutoff: string;
          capacity: number | null;
          minimum_age: number;
          maximum_age: number | null;
          shirt_sizes: Database["public"]["Enums"]["shirt_size"][];
          offers_shirt: boolean;
          shirt_price: number;
          offers_photos: boolean;
          photo_price: number;
          offers_mail: boolean;
          shipping_price: number;
          accepts_donations: boolean;
          donation_recipient: string;
          aid_stations: Json;
          schedule: Json;
          parking: string;
          directions: string;
          image_path: string | null;
          route_image_path: string | null;
          medal_image_path: string | null;
          ath_movil_account_id: string | null;
          /** Runners may submit finish evidence for review. */
          accepts_results: boolean;
          /** Finishers get the medal mailed, at no extra cost. */
          mails_medals: boolean;
          sold_out: boolean;
          /** Runners see the spots left, capacity bar and runner count. */
          show_spots_left: boolean;
          /** The event is on sale: sale_percent off each distance and each child. */
          on_sale: boolean;
          /** Whole percent off, 5 to 90; kept while the sale is off. */
          sale_percent: number;
          /** First and last day of the sale, inclusive; null leaves that end open. */
          sale_starts: string | null;
          sale_ends: string | null;
          /** Runners may pay by card; off for an ATH Móvil-only race. */
          accepts_card_payments: boolean;
          /** Adults may add children (under 18, at least the minimum age) to their sign-up. */
          allows_children: boolean;
          /** Dollars per child, whatever the distance. 0 is free. */
          child_price: number;
          /** Dollars of shipping per child's medal, on a race that mails medals. */
          child_shipping_price: number;
          /** Dollars of shipping for each shirt on an order; shirts are always mailed. */
          shirt_shipping_price: number;
          
          charges_sales_tax: boolean;created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organizer_id: string;
          slug: string;
          status?: Database["public"]["Enums"]["event_status"];
          published_at?: string | null;
          name: string;
          description?: string;
          type?: Database["public"]["Enums"]["event_type"] | null;
          event_date?: string | null;
          end_date?: string | null;
          start_time?: string | null;
          registration_opens?: string | null;
          registration_closes?: string | null;
          anywhere?: boolean;
          venue?: string | null;
          address?: string;
          city?: string | null;
          region?: string;
          postal_code?: string | null;
          country?: string;
          difficulty?: Database["public"]["Enums"]["event_difficulty"];
          terrain?: string;
          elevation_gain?: number;
          cutoff?: string;
          capacity?: number | null;
          minimum_age?: number;
          maximum_age?: number | null;
          shirt_sizes?: Database["public"]["Enums"]["shirt_size"][];
          offers_shirt?: boolean;
          shirt_price?: number;
          offers_photos?: boolean;
          photo_price?: number;
          offers_mail?: boolean;
          shipping_price?: number;
          accepts_donations?: boolean;
          donation_recipient?: string;
          aid_stations?: Json;
          schedule?: Json;
          parking?: string;
          directions?: string;
          image_path?: string | null;
          route_image_path?: string | null;
          medal_image_path?: string | null;
          ath_movil_account_id?: string | null;
          accepts_results?: boolean;
          mails_medals?: boolean;
          sold_out?: boolean;
          show_spots_left?: boolean;
          on_sale?: boolean;
          sale_percent?: number;
          sale_starts?: string | null;
          sale_ends?: string | null;
          accepts_card_payments?: boolean;
          allows_children?: boolean;
          child_price?: number;
          child_shipping_price?: number;
          shirt_shipping_price?: number;

          charges_sales_tax?: boolean;created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          organizer_id?: string;
          slug?: string;
          status?: Database["public"]["Enums"]["event_status"];
          published_at?: string | null;
          name?: string;
          description?: string;
          type?: Database["public"]["Enums"]["event_type"] | null;
          event_date?: string | null;
          end_date?: string | null;
          start_time?: string | null;
          registration_opens?: string | null;
          registration_closes?: string | null;
          anywhere?: boolean;
          venue?: string | null;
          address?: string;
          city?: string | null;
          region?: string;
          postal_code?: string | null;
          country?: string;
          difficulty?: Database["public"]["Enums"]["event_difficulty"];
          terrain?: string;
          elevation_gain?: number;
          cutoff?: string;
          capacity?: number | null;
          minimum_age?: number;
          maximum_age?: number | null;
          shirt_sizes?: Database["public"]["Enums"]["shirt_size"][];
          offers_shirt?: boolean;
          shirt_price?: number;
          offers_photos?: boolean;
          photo_price?: number;
          offers_mail?: boolean;
          shipping_price?: number;
          accepts_donations?: boolean;
          donation_recipient?: string;
          aid_stations?: Json;
          schedule?: Json;
          parking?: string;
          directions?: string;
          image_path?: string | null;
          route_image_path?: string | null;
          medal_image_path?: string | null;
          ath_movil_account_id?: string | null;
          accepts_results?: boolean;
          mails_medals?: boolean;
          sold_out?: boolean;
          show_spots_left?: boolean;
          on_sale?: boolean;
          sale_percent?: number;
          sale_starts?: string | null;
          sale_ends?: string | null;
          accepts_card_payments?: boolean;
          allows_children?: boolean;
          child_price?: number;
          child_shipping_price?: number;
          shirt_shipping_price?: number;

          charges_sales_tax?: boolean;created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "events_organizer_id_fkey";
            columns: ["organizer_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "events_ath_movil_account_id_fkey";
            columns: ["ath_movil_account_id"];
            isOneToOne: false;
            referencedRelation: "ath_movil_accounts";
            referencedColumns: ["id"];
          },
        ];
      };
      event_categories: {
        Row: {
          id: string;
          event_id: string;
          distance: Database["public"]["Enums"]["race_distance"];
          distance_km: number;
          price: number;
          capacity: number;
          start_time: string | null;
          position: number;
          created_at: string;
        };
        Insert: {
          id?: string;
          event_id: string;
          distance: Database["public"]["Enums"]["race_distance"];
          distance_km: number;
          price: number;
          capacity: number;
          start_time?: string | null;
          position?: number;
          created_at?: string;
        };
        Update: {
          id?: string;
          event_id?: string;
          distance?: Database["public"]["Enums"]["race_distance"];
          distance_km?: number;
          price?: number;
          capacity?: number;
          start_time?: string | null;
          position?: number;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "event_categories_event_id_fkey";
            columns: ["event_id"];
            isOneToOne: false;
            referencedRelation: "events";
            referencedColumns: ["id"];
          },
        ];
      };
      /**
       * The shirt designs an event shows at sign-up: a picture and a name
       * each, at the event's one shirt price. Written only by `save_event()`.
       */
      event_shirts: {
        Row: {
          id: string;
          event_id: string;
          name: string;
          /** Object path in the event-images bucket. */
          image_path: string;
          /** Runners may pick it; off for a design withdrawn after someone chose it. */
          offered: boolean;
          position: number;
          created_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [
          {
            foreignKeyName: "event_shirts_event_id_fkey";
            columns: ["event_id"];
            isOneToOne: false;
            referencedRelation: "events";
            referencedColumns: ["id"];
          },
        ];
      };
      registrations: {
        Row: {
          id: string;
          event_id: string;
          /** Null when the adult signed up only children (`racing` false). */
          category_id: string | null;
          /** False when the adult signed up only children: no distance, bib or result of their own. */
          racing: boolean;
          runner_id: string;
          /** Null until the payment is confirmed. */
          bib: number | null;
          first_name: string;
          last_name: string;
          email: string;
          phone: string;
          birth_date: string;
          gender: Database["public"]["Enums"]["profile_gender"];
          emergency_contact_name: string;
          emergency_contact_phone: string;
          club: string | null;
          /** The order's shirts (`registration_shirts`) go by mail, in its one shipment. */
          shirts_by_mail: boolean;
          wants_photos: boolean;
          ships_by_mail: boolean;
          mailing_address: string | null;
          donation: number;
          /** Our fee on this sign-up; $2.90 before the sales tax arrived. */
          service_fee: number;
          /** Puerto Rico sales tax (IVU) included in the amount. */
          sales_tax: number;
          /** The sale the order was priced with, in whole percent; 0 for none. */
          sale_percent: number;
          amount: number;
          created_at: string;
          status: Database["public"]["Enums"]["registration_status"];
          hold_expires_at: string | null;
          payment_intent_id: string | null;
          paid_at: string | null;
          confirmation_email_sent_at: string | null;
          payment_method: Database["public"]["Enums"]["payment_method"] | null;
          reminder_email_sent_at: string | null;
          shipped_at: string | null;
          shipping_email_sent_at: string | null;
          shipping_tracking: string | null;
          /** The medal goes in the runner's shipment rather than being picked up. */
          medal_by_mail: boolean;
          /** When the medal left in the shipment; a kit can go ahead of it. */
          medal_shipped_at: string | null;
          /** Retired: folded into `mailing_address`. */
          medal_mailing_address: string | null;
          /** Retired: folded into `shipping_tracking`. */
          medal_tracking: string | null;
          /** Retired: folded into `shipping_email_sent_at`. */
          medal_email_sent_at: string | null;
          /** The kit's number where the shipment's replaced it. Record only. */
          kit_tracking_before_merge: string | null;
          medal_picked_up_at: string | null;
          /** When the runner was checked in on race day; null until then. */
          checked_in_at: string | null;
          /** The reference number on the runner's ATH Móvil receipt, or the PayPal capture id. */
          payment_reference: string | null;
          /** Set while an ATH Móvil payment waits for an admin's review. */
          payment_submitted_at: string | null;
          payment_reviewed_at: string | null;
          payment_reviewed_by: string | null;
          payment_rejected_at: string | null;
          /** ATH Móvil references rejected on this sign-up; it takes none after 3. */
          payment_rejections: number;
          /** The ATH Móvil account the runner was told to pay. */
          ath_movil_account_id: string | null;
          /** The ATH Móvil Payment Button payment that confirmed it, if one did. */
          ath_movil_ecommerce_id: string | null;
          /** The PayPal order that confirmed it, if one did; its capture id is `payment_reference`. */
          paypal_order_id: string | null;
          /** Set when the organizer or an admin took the runner off the event. */
          cancelled_at: string | null;
          cancelled_by: string | null;
          /** When the current checkout hold began; it lasts at most 2 hours. */
          hold_started_at: string | null;
          /** Refunded through Stripe or PayPal on the confirming payment, in dollars. */
          amount_refunded: number;
          refunded_at: string | null;
          disputed_at: string | null;
          /**
           * Stripe's dispute status, e.g. "needs_response", "won", "lost"; a
           * PayPal dispute is mapped onto the same words.
           */
          dispute_status: string | null;
          /** When the runner accepted the waiver at sign-up; null if never recorded. */
          waiver_accepted_at: string | null;
          /** Which waiver text they accepted: `WAIVER_VERSION` in lib/legal.ts. */
          waiver_version: string | null;
          /** When the adult accepted the waiver for the children on this sign-up. */
          guardian_waiver_accepted_at: string | null;
          guardian_waiver_version: string | null;
        };
        Insert: never;
        /**
         * Service role only: the server records the PaymentIntent it opened,
         * when emails went out, and what Stripe reports about refunds and
         * disputes.
         */
        Update: {
          payment_intent_id?: string | null;
          confirmation_email_sent_at?: string | null;
          reminder_email_sent_at?: string | null;
          shipped_at?: string | null;
          shipping_email_sent_at?: string | null;
          shipping_tracking?: string | null;
          amount_refunded?: number;
          refunded_at?: string | null;
          disputed_at?: string | null;
          dispute_status?: string | null;
          waiver_accepted_at?: string | null;
          waiver_version?: string | null;
          guardian_waiver_accepted_at?: string | null;
          guardian_waiver_version?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "registrations_event_id_fkey";
            columns: ["event_id"];
            isOneToOne: false;
            referencedRelation: "events";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "registrations_category_id_fkey";
            columns: ["category_id"];
            isOneToOne: false;
            referencedRelation: "event_categories";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "registrations_runner_id_fkey";
            columns: ["runner_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "registrations_ath_movil_account_id_fkey";
            columns: ["ath_movil_account_id"];
            isOneToOne: false;
            referencedRelation: "ath_movil_accounts";
            referencedColumns: ["id"];
          },
        ];
      };
      /**
       * A shirt on a sign-up: its size, which of the event's designs, and what
       * it and its shipping cost when the order was priced. Written only by
       * `register_for_event()`.
       */
      registration_shirts: {
        Row: {
          id: string;
          registration_id: string;
          /** Order on the form, 1 to 6. */
          position: number;
          size: Database["public"]["Enums"]["shirt_size"];
          /** Null on an event that showed no designs. */
          design_id: string | null;
          price: number;
          /** 0 on shirts bought before shirts were mailed. */
          shipping_price: number;
          created_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [
          {
            foreignKeyName: "registration_shirts_registration_id_fkey";
            columns: ["registration_id"];
            isOneToOne: false;
            referencedRelation: "registrations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "registration_shirts_design_id_fkey";
            columns: ["design_id"];
            isOneToOne: false;
            referencedRelation: "event_shirts";
            referencedColumns: ["id"];
          },
        ];
      };
      /**
       * A child an adult added to their sign-up. Live while that sign-up is
       * confirmed or holding and `cancelled_at` is null. Written only by
       * functions; `cancelled_by` is not readable by clients.
       */
      registration_children: {
        Row: {
          id: string;
          registration_id: string;
          event_id: string;
          category_id: string;
          /** Order on the form, 1 to 3; bibs follow it. */
          position: number;
          first_name: string;
          last_name: string;
          birth_date: string;
          gender: Database["public"]["Enums"]["profile_gender"];
          /** What this child cost when the order was priced. */
          price: number;
          /** Null until the order is paid. */
          bib: number | null;
          checked_in_at: string | null;
          /** This child's medal rides in the order's shipment. */
          medal_by_mail: boolean;
          /** What mailing this child's medal cost when the order was priced. */
          shipping_price: number;
          medal_shipped_at: string | null;
          /** When the organizer or an admin took this child off the order. */
          cancelled_at: string | null;
          cancelled_by: string | null;
          created_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [
          {
            foreignKeyName: "registration_children_registration_id_fkey";
            columns: ["registration_id"];
            isOneToOne: false;
            referencedRelation: "registrations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "registration_children_event_id_fkey";
            columns: ["event_id"];
            isOneToOne: false;
            referencedRelation: "events";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "registration_children_category_id_fkey";
            columns: ["category_id"];
            isOneToOne: false;
            referencedRelation: "event_categories";
            referencedColumns: ["id"];
          },
        ];
      };
      ath_movil_accounts: {
        Row: {
          id: string;
          label: string;
          /** The business path runners search for: "/NeonsRunning". */
          path: string;
          /** Object path in the ath-movil-qr bucket. */
          qr_path: string | null;
          active: boolean;
          /** Who holds the business app; may approve payments into it. */
          owner_id: string | null;
          /** Has Payment Button keys on file; kept by a trigger. */
          button_enabled: boolean;
          created_at: string;
        };
        Insert: {
          id?: string;
          label: string;
          path: string;
          qr_path?: string | null;
          active?: boolean;
          owner_id?: string | null;
          created_at?: string;
        };
        Update: {
          label?: string;
          path?: string;
          qr_path?: string | null;
          active?: boolean;
          owner_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "ath_movil_accounts_owner_id_fkey";
            columns: ["owner_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      /** Payment Button API keys of an account. Service role only. */
      ath_movil_account_keys: {
        Row: {
          account_id: string;
          public_token: string;
          private_token: string;
          updated_at: string;
          updated_by: string | null;
        };
        Insert: {
          account_id: string;
          public_token: string;
          private_token: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          public_token?: string;
          private_token?: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "ath_movil_account_keys_account_id_fkey";
            columns: ["account_id"];
            isOneToOne: true;
            referencedRelation: "ath_movil_accounts";
            referencedColumns: ["id"];
          },
        ];
      };
      /** PayPal orders opened for sign-ups. Service role only. */
      paypal_orders: {
        Row: {
          order_id: string;
          registration_id: string | null;
          event_id: string | null;
          runner_id: string | null;
          email: string | null;
          amount: number;
          status: PayPalOrderStatus;
          capturing_at: string | null;
          capture_id: string | null;
          paid_total: number | null;
          completed_at: string | null;
          settled_at: string | null;
          refund_reason: string | null;
          refunding_at: string | null;
          refunded_at: string | null;
          refund_id: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          order_id: string;
          registration_id?: string | null;
          event_id?: string | null;
          runner_id?: string | null;
          email?: string | null;
          amount: number;
          status?: PayPalOrderStatus;
        };
        Update: {
          status?: PayPalOrderStatus;
          capturing_at?: string | null;
          capture_id?: string | null;
          paid_total?: number | null;
          completed_at?: string | null;
          settled_at?: string | null;
          refund_reason?: string | null;
          refunding_at?: string | null;
          refunded_at?: string | null;
          refund_id?: string | null;
        };
        Relationships: [];
      };
      /** Payments opened with the ATH Móvil Payment Button. Service role only. */
      ath_movil_button_payments: {
        Row: {
          ecommerce_id: string;
          registration_id: string | null;
          event_id: string | null;
          runner_id: string | null;
          email: string | null;
          account_id: string;
          amount: number;
          auth_token: string;
          status: AthMovilButtonStatus;
          expires_at: string;
          authorizing_at: string | null;
          reference_number: string | null;
          paid_total: number | null;
          completed_at: string | null;
          settled_at: string | null;
          refund_reason: string | null;
          refunding_at: string | null;
          refunded_at: string | null;
          refund_reference: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          ecommerce_id: string;
          registration_id?: string | null;
          event_id?: string | null;
          runner_id?: string | null;
          email?: string | null;
          account_id: string;
          amount: number;
          auth_token: string;
          status?: AthMovilButtonStatus;
          expires_at: string;
        };
        Update: {
          status?: AthMovilButtonStatus;
          authorizing_at?: string | null;
          reference_number?: string | null;
          paid_total?: number | null;
          completed_at?: string | null;
          settled_at?: string | null;
          refund_reason?: string | null;
          refunding_at?: string | null;
          refunded_at?: string | null;
          refund_reference?: string | null;
        };
        Relationships: [];
      };
      saved_events: {
        Row: {
          runner_id: string;
          event_slug: string;
          created_at: string;
        };
        Insert: {
          runner_id?: string;
          event_slug: string;
          created_at?: string;
        };
        Update: never;
        Relationships: [
          {
            foreignKeyName: "saved_events_runner_id_fkey";
            columns: ["runner_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "saved_events_event_slug_fkey";
            columns: ["event_slug"];
            isOneToOne: false;
            referencedRelation: "events";
            referencedColumns: ["slug"];
          },
        ];
      };
      race_results: {
        Row: {
          id: string;
          registration_id: string;
          event_id: string;
          category_id: string;
          runner_id: string;
          finish_seconds: number;
          /** The distance the runner's app recorded, if given; pace uses it over the category's. */
          distance_run_km: number | null;
          /** Object path in the private race-evidence bucket; null on a result the organizer recorded. */
          evidence_path: string | null;
          status: Database["public"]["Enums"]["result_status"];
          /** The organizer's reason, on a rejection. */
          review_note: string | null;
          submitted_at: string;
          reviewed_at: string | null;
          reviewed_by: string | null;
          disqualified_at: string | null;
          disqualified_by: string | null;
          /** Why the result was disqualified; shown to the runner. */
          disqualification_reason: string | null;
          /** When a platform admin last corrected it (`admin_correct_race_result()`). */
          corrected_at: string | null;
          corrected_by: string | null;
          /** An admin removed the screenshot: not to be read as a result the organizer recorded. */
          evidence_removed_at: string | null;
        };
        Insert: never;
        Update: never;
        Relationships: [
          {
            foreignKeyName: "race_results_registration_id_fkey";
            columns: ["registration_id"];
            isOneToOne: true;
            referencedRelation: "registrations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "race_results_event_id_fkey";
            columns: ["event_id"];
            isOneToOne: false;
            referencedRelation: "events";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "race_results_category_id_fkey";
            columns: ["category_id"];
            isOneToOne: false;
            referencedRelation: "event_categories";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "race_results_runner_id_fkey";
            columns: ["runner_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      race_result_corrections: {
        Row: {
          id: string;
          result_id: string;
          corrected_at: string;
          corrected_by: string | null;
          reason: string;
          old_finish_seconds: number;
          new_finish_seconds: number;
          old_distance_run_km: number | null;
          new_distance_run_km: number | null;
          /** The path only; the file itself is deleted once replaced or removed. */
          old_evidence_path: string | null;
          new_evidence_path: string | null;
          /** Set on a correction that moved the result to another runner. */
          old_runner_id: string | null;
          new_runner_id: string | null;
        };
        Insert: never;
        Update: never;
        Relationships: [
          {
            foreignKeyName: "race_result_corrections_result_id_fkey";
            columns: ["result_id"];
            isOneToOne: false;
            referencedRelation: "race_results";
            referencedColumns: ["id"];
          },
        ];
      };
      /** Results an admin deleted, as they were (`admin_delete_race_result()`). */
      race_result_deletions: {
        Row: {
          id: string;
          deleted_at: string;
          deleted_by: string | null;
          reason: string;
          /** The deleted result's own id; it points at nothing now. */
          result_id: string;
          event_id: string | null;
          registration_id: string | null;
          runner_id: string | null;
          status: Database["public"]["Enums"]["result_status"];
          finish_seconds: number;
          distance_run_km: number | null;
          /** The path only; the file itself is deleted. */
          evidence_path: string | null;
          submitted_at: string;
          reviewed_at: string | null;
        };
        Insert: never;
        Update: never;
        Relationships: [
          {
            foreignKeyName: "race_result_deletions_event_id_fkey";
            columns: ["event_id"];
            isOneToOne: false;
            referencedRelation: "events";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "race_result_deletions_registration_id_fkey";
            columns: ["registration_id"];
            isOneToOne: false;
            referencedRelation: "registrations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "race_result_deletions_runner_id_fkey";
            columns: ["runner_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      event_moderation_log: {
        Row: {
          id: string;
          /** Null once the event itself is gone; the name and slug remain. */
          event_id: string | null;
          event_name: string;
          event_slug: string;
          action: "removed" | "restored";
          /** Why an admin removed it; null on a restore. */
          reason: string | null;
          actor_id: string | null;
          created_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [
          {
            foreignKeyName: "event_moderation_log_event_id_fkey";
            columns: ["event_id"];
            isOneToOne: false;
            referencedRelation: "events";
            referencedColumns: ["id"];
          },
        ];
      };
      email_outbox: {
        Row: {
          id: string;
          /** The `Email` handed to Brevo (lib/email/brevo.ts). */
          payload: Json;
          tag: string | null;
          created_at: string;
          attempts: number;
          next_attempt_at: string;
          sent_at: string | null;
          last_error: string | null;
        };
        /** Service role only. */
        Insert: {
          id?: string;
          payload: Json;
          tag?: string | null;
          created_at?: string;
          attempts?: number;
          next_attempt_at?: string;
          sent_at?: string | null;
          last_error?: string | null;
        };
        Update: {
          attempts?: number;
          next_attempt_at?: string;
          sent_at?: string | null;
          last_error?: string | null;
        };
        Relationships: [];
      };
      account_deletion_requests: {
        Row: {
          user_id: string;
          requested_at: string;
          /** When the team's email went out; null until then. */
          team_notified_at: string | null;
        };
        Insert: never;
        /** Service role only: the server records the team's email. */
        Update: {
          team_notified_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "account_deletion_requests_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: true;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
    };
    Views: {
      /** One row per spot on an event: racing adults and live children. */
      event_spots: {
        Row: {
          event_id: string;
          category_id: string;
          registration_id: string;
          /** Null for the adult's own spot. */
          child_id: string | null;
          runner_id: string;
          status: Database["public"]["Enums"]["registration_status"];
          hold_expires_at: string | null;
          paid_at: string | null;
          created_at: string;
          gender: Database["public"]["Enums"]["profile_gender"];
          birth_date: string;
        };
        Relationships: [];
      };
    };
    Functions: {
      is_organizer: { Args: Record<PropertyKey, never>; Returns: boolean };
      request_account_deletion: {
        Args: Record<PropertyKey, never>;
        Returns: Database["public"]["Tables"]["account_deletion_requests"]["Row"];
      };
      cancel_account_deletion: {
        Args: Record<PropertyKey, never>;
        Returns: Database["public"]["Tables"]["account_deletion_requests"]["Row"];
      };
      platform_stats: {
        Args: Record<PropertyKey, never>;
        Returns: {
          races: number;
          runners: number;
          organizers: number;
          clubs: number;
        }[];
      };
      registration_counts: {
        Args: { p_event_ids: string[] };
        Returns: { category_id: string; registered: number }[];
      };
      search_events: {
        Args: {
          p_today: string;
          p_query?: string;
          p_distances?: Database["public"]["Enums"]["race_distance"][];
          p_types?: Database["public"]["Enums"]["event_type"][];
          p_difficulties?: Database["public"]["Enums"]["event_difficulty"][];
          p_statuses?: string[];
          p_max_price?: number;
          p_until?: string;
          p_sort?: string;
          p_limit?: number;
          p_offset?: number;
        };
        Returns: { id: string; total: number }[];
      };
      /** A published event's accepted results, runners with a public profile only. */
      public_event_results: {
        Args: { p_event_id: string };
        Returns: {
          id: string;
          runner_id: string;
          runner_name: string;
          bib: number;
          category_id: string;
          category_position: number;
          distance: Database["public"]["Enums"]["race_distance"];
          distance_km: number;
          finish_seconds: number;
          place: number;
          distance_run_km: number | null;
        }[];
      };
      /** Published events with any result `public_event_results()` lists. */
      public_result_events: {
        Args: Record<PropertyKey, never>;
        Returns: {
          event_id: string;
          slug: string;
          name: string;
          event_date: string | null;
          anywhere: boolean;
          city: string | null;
          region: string;
          finishers: number;
        }[];
      };
      save_event: {
        Args: {
          p_id: string | null;
          p_slug: string;
          p_event: Json;
          p_categories: Json;
        };
        Returns: Database["public"]["Tables"]["events"]["Row"];
      };
      register_for_event: {
        Args: { p_category_id: string; p_details: Json };
        Returns: Database["public"]["Tables"]["registrations"]["Row"];
      };
      confirm_registration_payment: {
        Args: {
          p_registration_id: string;
          p_payment_intent_id: string;
          p_amount_cents: number;
        };
        Returns: Database["public"]["Tables"]["registrations"]["Row"];
      };
      confirm_ath_movil_button_payment: {
        Args: { p_ecommerce_id: string };
        Returns: Database["public"]["Tables"]["registrations"]["Row"];
      };
      confirm_paypal_payment: {
        Args: { p_order_id: string };
        Returns: Database["public"]["Tables"]["registrations"]["Row"];
      };
      cancel_unpaid_paypal_registration: {
        Args: { p_capture_id: string };
        Returns: Database["public"]["Tables"]["registrations"]["Row"] | null;
      };
      cancel_unpaid_registration: {
        Args: { p_payment_intent_id: string };
        Returns: Database["public"]["Tables"]["registrations"]["Row"] | null;
      };
      is_platform_admin: {
        Args: Record<PropertyKey, never>;
        Returns: boolean;
      };
      submit_ath_movil_payment: {
        Args: { p_registration_id: string; p_reference: string };
        Returns: Database["public"]["Tables"]["registrations"]["Row"];
      };
      ath_movil_review_queue: {
        Args: Record<PropertyKey, never>;
        Returns: {
          id: string;
          event_name: string;
          event_date: string;
          first_name: string;
          last_name: string;
          email: string;
          phone: string;
          amount: number;
          payment_reference: string;
          payment_submitted_at: string;
          /** Null for payments submitted before accounts were rows. */
          account_label: string | null;
          account_path: string | null;
        }[];
      };
      delete_event: {
        Args: { p_event_id: string };
        Returns: Database["public"]["Tables"]["events"]["Row"];
      };
      mark_shipment_shipped: {
        Args: { p_registration_id: string; p_tracking?: string | null };
        Returns: Database["public"]["Tables"]["registrations"]["Row"];
      };
      mark_medal_picked_up: {
        Args: { p_registration_id: string };
        Returns: Database["public"]["Tables"]["registrations"]["Row"];
      };
      set_checked_in: {
        Args: { p_registration_id: string; p_checked_in: boolean };
        Returns: Database["public"]["Tables"]["registrations"]["Row"];
      };
      set_child_checked_in: {
        Args: { p_child_id: string; p_checked_in: boolean };
        Returns: Database["public"]["Tables"]["registration_children"]["Row"];
      };
      remove_registration_child: {
        Args: { p_child_id: string };
        Returns: Database["public"]["Tables"]["registration_children"]["Row"];
      };
      set_medal_delivery: {
        Args: { p_registration_id: string; p_by_mail: boolean; p_address?: string | null };
        Returns: Database["public"]["Tables"]["registrations"]["Row"];
      };
      remove_registration: {
        Args: { p_registration_id: string };
        Returns: Database["public"]["Tables"]["registrations"]["Row"];
      };
      return_registration_to_pending: {
        Args: { p_registration_id: string };
        Returns: Database["public"]["Tables"]["registrations"]["Row"];
      };
      /** See `OrganizerSummary` in lib/events/organizer.ts for the shape. */
      organizer_dashboard_summary: {
        Args: { p_organizer_id: string; p_since: string; p_today: string };
        Returns: Json;
      };
      event_signup_totals: {
        Args: { p_event_ids: string[] };
        Returns: { event_id: string; registered: number; revenue: number }[];
      };
      /** Service role only: count a call, and say whether it is within the limit. */
      hit_rate_limit: {
        Args: { p_key: string; p_limit: number; p_window: string };
        Returns: boolean;
      };
      /** Service role only: evidence files older than a day that no result names. */
      orphaned_evidence: {
        Args: { p_limit?: number };
        Returns: string[];
      };
      can_review_ath_movil_payment: {
        Args: { p_registration_id: string };
        Returns: boolean;
      };
      review_ath_movil_payment: {
        Args: {
          p_registration_id: string;
          p_approve: boolean;
          /** The submission the reviewer was shown; refused if sent again since. */
          p_submitted_at?: string;
        };
        Returns: Database["public"]["Tables"]["registrations"]["Row"];
      };
      submit_race_result: {
        Args: {
          p_event_id: string;
          p_finish_seconds: number;
          p_evidence_path: string;
          p_distance_run_km?: number | null;
        };
        Returns: Database["public"]["Tables"]["race_results"]["Row"];
      };
      review_race_result: {
        Args: {
          p_result_id: string;
          p_accept: boolean;
          p_submitted_at: string;
          p_note?: string | null;
        };
        Returns: Database["public"]["Tables"]["race_results"]["Row"];
      };
      disqualify_race_result: {
        Args: { p_result_id: string; p_reason: string };
        Returns: Database["public"]["Tables"]["race_results"]["Row"];
      };
      record_race_result: {
        Args: { p_registration_id: string; p_finish_seconds: number };
        Returns: Database["public"]["Tables"]["race_results"]["Row"];
      };
      reinstate_race_result: {
        Args: { p_result_id: string };
        Returns: Database["public"]["Tables"]["race_results"]["Row"];
      };
      admin_correct_race_result: {
        Args: {
          p_result_id: string;
          p_version: string;
          p_finish_seconds: number;
          p_distance_run_km: number | null;
          p_evidence_path: string | null;
          p_remove_evidence: boolean;
          p_reason: string;
          /** A paid sign-up of the same event to move the result to. */
          p_move_to_registration?: string | null;
        };
        Returns: Database["public"]["Tables"]["race_result_corrections"]["Row"];
      };
      admin_delete_race_result: {
        Args: { p_result_id: string; p_version: string; p_reason: string };
        Returns: Database["public"]["Tables"]["race_result_deletions"]["Row"];
      };
      admin_result_move_targets: {
        Args: { p_result_id: string; p_query?: string; p_limit?: number };
        Returns: {
          registration_id: string;
          runner_id: string;
          runner_name: string;
          bib: number;
          distance: Database["public"]["Enums"]["race_distance"];
          same_category: boolean;
        }[];
      };
      admin_remove_event: {
        Args: { p_event_id: string; p_reason: string };
        Returns: Database["public"]["Tables"]["events"]["Row"];
      };
      admin_restore_event: {
        Args: { p_event_id: string };
        Returns: Database["public"]["Tables"]["events"]["Row"];
      };
      admin_list_events: {
        Args: { p_query?: string; p_removed?: boolean };
        Returns: {
          id: string;
          slug: string;
          name: string;
          status: Database["public"]["Enums"]["event_status"];
          event_date: string | null;
          last_day: string | null;
          organizer_name: string | null;
          paid_runners: number;
          accepted_results: number;
          payments_under_review: number;
          /** Only for a removed event: its latest removal. */
          removed_at: string | null;
          removal_reason: string | null;
        }[];
      };
      admin_list_users: {
        Args: { p_query?: string; p_limit?: number; p_offset?: number };
        Returns: {
          id: string;
          handle: string;
          full_name: string;
          email: string;
          phone: string | null;
          emergency_contact_name: string | null;
          emergency_contact_phone: string | null;
          account_type: Database["public"]["Enums"]["account_type"];
          is_admin: boolean;
          city: string | null;
          club: string | null;
          is_public: boolean;
          avatar_path: string | null;
          created_at: string;
          last_sign_in_at: string | null;
          total_count: number;
        }[];
      };
      admin_list_payments: {
        Args: {
          p_query?: string;
          p_method?: Database["public"]["Enums"]["payment_method"];
          p_from?: string;
          p_to?: string;
          p_sort?: string;
          p_desc?: boolean;
          p_limit?: number;
          p_offset?: number;
        };
        Returns: {
          id: string;
          event_id: string;
          event_name: string;
          event_slug: string;
          runner_id: string;
          first_name: string;
          last_name: string;
          email: string;
          bib: number | null;
          status: Database["public"]["Enums"]["registration_status"];
          payment_method: Database["public"]["Enums"]["payment_method"] | null;
          amount: number;
          amount_refunded: number;
          refunded_at: string | null;
          dispute_status: string | null;
          payment_reference: string | null;
          payment_intent_id: string | null;
          paid_at: string;
          total_count: number;
          total_amount: number;
        }[];
      };
      admin_payment_kpis: {
        Args: {
          p_query?: string;
          p_method?: Database["public"]["Enums"]["payment_method"];
          p_from?: string;
          p_to?: string;
        };
        Returns: {
          payments: number;
          gross: number;
          refunded: number;
          refunds: number;
          disputes_lost: number;
          disputes_open: number;
          disputes_open_count: number;
          net: number;
          service_fees: number;
          sales_tax: number;
          donations: number;
          card_gross: number;
          card_count: number;
          ath_gross: number;
          ath_count: number;
          paypal_gross: number;
          paypal_count: number;
        }[];
      };
      removed_event_visible: {
        Args: { p_event_id: string };
        Returns: boolean;
      };
    };
    Enums: {
      account_type: "runner" | "organizer";
      event_type:
        | "Road Race"
        | "Trail"
        | "Track"
        | "Fun Run"
        | "Charity Run"
        | "Virtual Race"
        | "Relay"
        | "Kids Race";
      race_distance:
        | "1 Mile"
        | "3K"
        | "5K"
        | "10K"
        | "Half Marathon"
        | "Marathon"
        | "Ultra";
      event_difficulty: "Easy" | "Moderate" | "Hard";
      event_status: "draft" | "published" | "removed";
      registration_status: "pending" | "confirmed" | "cancelled";
      payment_method: "stripe" | "ath_movil" | "paypal";
      result_status: "pending" | "accepted" | "rejected" | "disqualified";
      profile_gender: "f" | "m" | "x";
      shirt_size: "XS" | "S" | "M" | "L" | "XL" | "XXL";
    };
    CompositeTypes: { [_ in never]: never };
  };
};

type PublicSchema = Database["public"];

export type Tables<T extends keyof PublicSchema["Tables"]> =
  PublicSchema["Tables"][T]["Row"];

export type TablesInsert<T extends keyof PublicSchema["Tables"]> =
  PublicSchema["Tables"][T]["Insert"];

export type TablesUpdate<T extends keyof PublicSchema["Tables"]> =
  PublicSchema["Tables"][T]["Update"];

export type Enums<T extends keyof PublicSchema["Enums"]> =
  PublicSchema["Enums"][T];
