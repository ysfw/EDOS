package com.edos.common.constants;

public final class ValidationConstants {

    public static final int MAX_FULL_NAME_LENGTH = 100;
    public static final int MAX_EMAIL_LENGTH = 255;
    public static final int MIN_PASSWORD_LENGTH = 8;
    public static final int MAX_PASSWORD_LENGTH = 72;
    public static final int MIN_JWT_SECRET_BYTES = 32;

    public static final String MIN_LAT = "-90.0";
    public static final String MAX_LAT = "90.0";
    public static final String MIN_LON = "-180.0";
    public static final String MAX_LON = "180.0";
    public static final int MIN_SEVERITY = 1;
    public static final int MAX_SEVERITY = 5;
    public static final int MAX_DESCRIPTION_LENGTH = 500;

    private ValidationConstants() {}
}
